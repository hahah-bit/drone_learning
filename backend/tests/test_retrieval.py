"""Regression tests for natural-language queries, page selection and scoped follow-ups."""

import pytest

from app.services.sag2 import add_text_source
from app.services.sag_answer import NO_EVIDENCE, Question, _local_answer, _retrieve


@pytest.fixture()
def library(test_app):
    with test_app.state.session_factory() as db:
        guide = add_text_source(
            db, title="教育四旋翼入门",
            content="# 中文导读\n从零准备无人机项目，先列明学习目标和预算，再熟悉仿真工具。\n"
                    "# 第 3 页 · 准备\nRead the learning requirements before opening the kit.",
        )
        other = add_text_source(
            db, title="无人机保护罩设计",
            content="# 中文导读\n微型无人机的桨叶保护罩采用可更换的卡扣。\n"
                    "# Disclaimer\nYou are responsible for handling the drone and its parts.",
        )
        yield db, guide, other


def test_intro_and_contextual_followups_use_the_same_guide(library):
    db, guide, _ = library
    for prompt in [
        "从0-1一个无人机要准备什么", "新手入门先学什么", "从零开始学四旋翼，需要准备什么？",
        "从零开始做无人机需要买什么东西",
    ]:
        evidence, query = _retrieve(db, Question(question=prompt))
        assert evidence[0].source_id == guide.id
        answer = _local_answer(evidence, query)
        assert "学习目标" in answer.answer
        assert "保护罩" not in answer.answer and "responsible" not in answer.answer
        history = [
            {"role": "user", "content": prompt},
            {"role": "assistant", "content": "不当作证据使用的历史答案"},
            {"role": "user", "content": "具体呢？"},
        ]
        summary = _local_answer(*_retrieve(db, Question(question="这个主要讲了什么", history=history)))
        assert guide.title in summary.answer
        assert "学习目标" in summary.answer and "历史答案" not in summary.answer
        assert {c.source_id for c in summary.citations} == {guide.id}


def test_prior_source_must_still_be_available_and_within_scope(library):
    db, guide, other = library
    request = Question(question="这本 PDF 主要讲了啥？", prior_source_ids=[other.id])
    summary = _local_answer(*_retrieve(db, request))
    assert "卡扣" in summary.answer
    request.source_ids = [guide.id]
    assert "卡扣" not in _local_answer(*_retrieve(db, request)).answer
    request.source_ids = []
    assert not _retrieve(db, request)[0]
    request.source_ids = None
    other.enabled = False
    db.flush()
    assert not _retrieve(db, request)[0]


def test_generic_subject_or_different_model_cannot_justify_an_answer(library):
    db, _, _ = library
    for prompt in ["无人机怎么办护照？", "PX4-899 的保护罩怎么选？"]:
        answer = _local_answer(*_retrieve(db, Question(question=prompt)))
        assert answer.answer == NO_EVIDENCE and not answer.citations


def test_long_summary_includes_final_chapters_and_exact_lookup_keeps_page(library):
    db, _, _ = library
    source = add_text_source(
        db, title="导览手册",
        content="\n\n".join(
            f"# 第 {i} 页\n观察记录 SAMPLE-{i}，本章介绍了实验室的分组记录方式和数据保存流程。"
            for i in range(1, 23)
        ),
    )
    evidence, _ = _retrieve(db, Question(question="请概括这本书", source_ids=[source.id]))
    assert len(evidence) == 8 and evidence[0].section == "第 1 页" and evidence[-1].section == "第 22 页"
    result = _local_answer(*_retrieve(db, Question(question="SAMPLE-17 在哪一页？")))
    assert [c.section for c in result.citations] == ["第 17 页"]


def test_search_repairs_pdf_wrapping_but_preserves_original_quotes(library):
    db, _, _ = library
    content = "The simu-\nlator records checkpoints.\n\n试 验 数\n据 与 对 照 组。"
    source = add_text_source(db, title="实验记录", content=content)
    for prompt, excerpt in zip(["模拟器", "试验数据"], content.split("\n\n")):
        result = _local_answer(*_retrieve(db, Question(question=prompt)))
        assert result.citations[0].source_id == source.id
        assert result.citations[0].excerpt == excerpt


def test_specific_question_prefers_chapter_over_short_introduction(library):
    db, _, _ = library
    source = add_text_source(
        db, title="学生手册",
        content="# 中文导读\n手册在第 16 页介绍了飞行日志，其余章节介绍了其他记录。\n"
                "# 第 16 页 · 飞行日志怎么写\n每份飞行日志要记录时间和地点，以及观测员姓名。",
    )
    for prompt in ["飞行日志怎么写", "第 16 页讲飞行日志吗"]:
        result = _local_answer(*_retrieve(db, Question(question=prompt)))
        assert result.citations[0].source_id == source.id
        assert result.citations[0].section == "第 16 页 · 飞行日志怎么写"
        assert "时间和地点" in result.answer
