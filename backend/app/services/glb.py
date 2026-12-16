"""Bounded GLB 2.0 subset for static project illustrations.

See https://registry.khronos.org/glTF/specs/2.0/glTF-2.0.html#binary-gltf-layout
This intake check enforces the viewer's resource limits, not full GLTF conformance.
"""

import io
import json
import struct
from collections.abc import Callable
from typing import BinaryIO

from app.core.errors import ApiError

ImageParser = Callable[[BinaryIO], tuple[int, int] | None]
_EXTENSIONS = {"KHR_materials_unlit", "KHR_texture_transform"}
_COMPONENT = {5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4}
_WIDTH = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4}


def _check(valid: bool) -> None:
    if not valid:
        raise ValueError


def _index(value: int) -> int:
    _check(type(value) is int and value >= 0)
    return value


def _object(item: dict) -> dict:
    # Check nested objects too. Never resolve URLs, data URIs or compressed extensions.
    _check("uri" not in item and not (item.get("extensions", {}).keys() - _EXTENSIONS))
    return item


def _check_scene(doc: dict) -> None:
    accessors, meshes, nodes = doc["accessors"], doc["meshes"], doc["nodes"]
    _check(0 < len(nodes) <= 4096 and 0 < len(meshes) <= 4096)
    sizes = []
    for mesh in meshes:
        size = 0
        for primitive in mesh["primitives"]:
            _check(not primitive.get("targets"))
            attrs = primitive["attributes"]
            pos = accessors[_index(attrs["POSITION"])]
            _check(pos["type"] == "VEC3" and pos["componentType"] == 5126)
            for idx in attrs.values():
                _check(accessors[_index(idx)]["count"] == pos["count"])
            if "indices" in primitive:
                indices = accessors[_index(primitive["indices"])]
                _check(indices["type"] == "SCALAR" and indices["componentType"] in (5121, 5123, 5125))
                size += indices["count"]
            else:
                size += pos["count"]
        _check(size > 0)
        sizes.append(size)

    scene = doc["scenes"][_index(doc.get("scene", 0))]
    stack = [(idx, 0) for idx in scene["nodes"]]
    seen, total = set(), 0
    while stack:
        idx, depth = stack.pop()
        _check(idx not in seen and depth < 96)
        seen.add(idx)
        node = nodes[_index(idx)]
        if "mesh" in node:
            total += sizes[_index(node["mesh"])]
        stack.extend((child, depth + 1) for child in node.get("children", []))
    _check(0 < total <= 6_000_000)


def _check_file(fp: BinaryIO, size: int, parsers: dict[str, ImageParser]) -> None:
    magic, version, declared, length, kind = struct.unpack("<4sIII4s", fp.read(20))
    _check(magic == b"glTF" and version == 2 and declared == size)
    _check(kind == b"JSON" and 0 < length <= 2 * 1024 * 1024 and length % 4 == 0)
    doc = json.loads(fp.read(length).decode("utf-8"), object_hook=_object)
    _check(doc["asset"]["version"] == "2.0" and not doc.get("animations") and not doc.get("skins"))
    for key in ("extensionsRequired", "extensionsUsed"):
        _check(set(doc.get(key, ())) <= _EXTENSIONS)
    length, kind = struct.unpack("<I4s", fp.read(8))
    _check(kind == b"BIN\x00" and length % 4 == 0 and fp.tell() + length == size)
    buffer, = doc["buffers"]
    limit = _index(buffer["byteLength"])
    _check(0 <= length - limit <= 3)
    data = fp.read(length)

    views = doc["bufferViews"]
    _check(len(views) <= 10_000)
    allocated = 0
    for view in views:
        offset, length = _index(view.get("byteOffset", 0)), _index(view["byteLength"])
        _check(view["buffer"] == 0 and length > 0 and offset + length <= limit)
        allocated += length
    _check(allocated <= 40 * 1024 * 1024)
    for accessor in doc["accessors"]:
        view = views[_index(accessor["bufferView"])]
        width = _COMPONENT[accessor["componentType"]] * _WIDTH[accessor["type"]]
        stride = _index(view.get("byteStride", width))
        count = _index(accessor["count"])
        _check("sparse" not in accessor and count > 0 and width <= stride <= 252)
        _check(_index(accessor.get("byteOffset", 0)) + (count - 1) * stride + width <= view["byteLength"])

    images = doc.get("images", [])
    _check(len(images) <= 32)
    pixels = 0
    for image in images:
        view = views[_index(image["bufferView"])]
        offset = view.get("byteOffset", 0)
        dims = parsers[image["mimeType"]](io.BytesIO(data[offset:offset + view["byteLength"]]))
        _check(dims is not None and 0 < min(dims) <= max(dims) <= 4096)
        pixels += dims[0] * dims[1]
    _check(pixels <= 4096 * 4096)
    _check_scene(doc)


def validate_glb(fp: BinaryIO, size: int, parsers: dict[str, ImageParser]) -> None:
    try:
        _check_file(fp, size, parsers)
    except (ValueError, KeyError, IndexError, TypeError, AttributeError, RecursionError, struct.error) as exc:
        raise ApiError(422, "INVALID_GLB", "请上传完整的 GLB 2.0 静态模型，关闭压缩和动画，内嵌 PNG 或 JPEG 贴图。") from exc
