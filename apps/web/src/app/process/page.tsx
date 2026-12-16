import { cache } from "react";
import Link from "next/link";
import type { Metadata } from "next";
import { ArrowDown, ArrowUp, ArrowUpRight, ChevronRight, CircleCheck, CornerDownRight, ListOrdered, Route } from "lucide-react";
import katex from "katex";
import "katex/dist/katex.min.css";
import { renderMarkdown } from "@drone/content-renderer";
import { type FlowSection, flowNumbers } from "@drone/ui";
import { FlowArt } from "@drone/ui/flow-art";
import pcbPhoto from "@drone/ui/pcb-photo.jpg";
import { bookDocs, docHref, getFlows, getNavigation } from "@/lib/api";
import { FlowModel } from "@/components/FlowModel";
import { CodeBlock, Magnifier, Playground, Story } from "./FlowReading";
import "./flows.css";

type Props = { searchParams: Promise<{ stage?: string }> };
const load = cache(getFlows);
const n = (i: number) => String(i + 1).padStart(2, "0");
const stageLink = (id: string) => "/process?stage=" + encodeURIComponent(id);
const asset = (id: string) => "/api/v1/public/assets/" + encodeURIComponent(id);

export async function generateMetadata({searchParams}: Props): Promise<Metadata> {
  const {stage} = await searchParams;
  const selected = stage && (await load())?.items.find(f => f.id === stage);
  return { title: selected ? selected.title + " · 实践流程" : "实践流程" };
}

function Equation({ value }: { value: string }) {
  try {
    const html = katex.renderToString(value, {displayMode: true, trust: false, maxExpand: 500, maxSize: 20});
    return <div className="flow-equation" dangerouslySetInnerHTML={{ __html: html }}/>;
  } catch {
    return <pre className="flow-equation">{value}</pre>;
  }
}

function Figure({ section }: { section: FlowSection }) {
  const {image, caption, title} = section;
  const photo = image === "pcb-photo";
  const plot = image === "rc-plot";
  const diagram = image === "schematic";
  return <figure className="flow-figure">
    {plot ? <Playground/> : <Magnifier label={caption || title}>
      {diagram ? <FlowArt name="schematic"/> :
        <img src={photo ? pcbPhoto.src : asset(image)} loading="lazy" alt={caption || title}
          width={photo ? pcbPhoto.width : undefined} height={photo ? pcbPhoto.height : undefined}/>}
    </Magnifier>}
    {(caption || photo) && <figcaption>
      {caption && <span>{caption}</span>}
      {photo && <span><a href="https://commons.wikimedia.org/wiki/File:MATEKSys_F405-WSE_FC.jpg" target="_blank" rel="noreferrer">
        SokilFPV / Wikimedia Commons</a> · <a href="https://creativecommons.org/licenses/by-sa/4.0/" target="_blank" rel="noreferrer">
          CC BY-SA 4.0</a> · 原图</span>}
    </figcaption>}
  </figure>;
}

function StoryEntry({section: s, number, index}: {section: FlowSection; number: string; index: number}) {
  const Heading = s.depth === 1 ? "h3" : s.depth === 2 ? "h4" : "h5";
  return <section className={"story-entry level-" + s.depth} id={"step-" + (index+1)} tabIndex={-1}>
    <div className="entry-reveal">
      <Heading>
        <a className="section-marker" href={"#step-" + (index+1)} aria-label={"定位到 " + s.title}>{number}</a>
        {s.title}
      </Heading>
      {s.body && <div className="prose" dangerouslySetInnerHTML={{__html: renderMarkdown(s.body)}}/>}
      {s.formula && <Equation value={s.formula}/>}
      {s.image && <Figure section={s}/>}
      {s.model && <div className="flow-exhibit"><FlowModel model={s.model === "pcb" ? "pcb" : asset(s.model)}/></div>}
      {s.parameters.length > 0 && <div className="flow-parameters">
        <table aria-label={s.title + " 参数表"}>
          <thead><tr><th>参数</th><th>数值</th><th>单位</th></tr></thead>
          <tbody>{s.parameters.map((p,i) => <tr key={i}><th scope="row">{p.name}</th><td>{p.value}</td><td>{p.unit || "—"}</td></tr>)}</tbody>
        </table>
      </div>}
      {s.code && <CodeBlock code={s.code} language={s.language}/>}
      {!!s.checklist.length && <ul className="flow-checklist">{s.checklist.map((item,i) =>
        <li key={i}><CircleCheck size={17} strokeWidth={1.8}/>{item}</li>
      )}</ul>}
    </div>
  </section>;
}

export default async function ProcessPage({searchParams}: Props) {
  const [{stage}, data] = await Promise.all([searchParams, load()]);
  if (!data || !data.items.length) return <p className="empty-line">{data ? "还没有发布实践流程。" : "流程暂时无法加载，请稍后刷新。"}</p>;
  const stages = data.items;
  const selected = stage ? stages.find(f => f.id === stage) : stages.find(f => f.sections.length) || stages[0];
  const index = selected ? stages.indexOf(selected) : -1;
  const numbers = selected ? flowNumbers(selected.sections) : [];
  const navigation = selected?.references.some(r => r.url.startsWith("/")) ? await getNavigation() : null;
  const available = new Set(navigation?.books.flatMap(book => bookDocs(book).map(docHref)));
  const references = selected?.references.filter(ref => {
    const path = ref.url.split(/[?#]/)[0];
    return !navigation || !/^\/(issues|tutorials|process)\/[^/]+$/.test(path) || available.has(path);
  }) ?? [];
  const next = stages.slice(index+1).find(f => f.sections.length);
  const first = stages.find(f => f.sections.length);

  return <div className="flow-page" id="milestones">
    <header className="flow-intro">
      <h1>实践流程</h1>
      <span>{stages.length} 个阶段</span>
      {selected && !!selected.sections.length && <a href="#step-1">阅读当前阶段 <ArrowDown size={15}/></a>}
    </header>
    <nav className="stage-picker" aria-label="项目阶段">
      {stages.map((flow,i) => (
        <Link href={stageLink(flow.id) + "#record"} key={flow.id} aria-current={flow===selected?"page":undefined} className="stage-tile">
          <span className="stage-index">{n(i)}</span>
          <span className="stage-total">{flow.sections.length ? flow.sections.length + " 小节" : "计划中"}</span>
          <div className="stage-illustration">
            {!flow.cover ? <ListOrdered size={60} strokeWidth={1}/> :
              flow.cover.length === 36 ? <img src={asset(flow.cover)} alt=""/> : <FlowArt name={flow.cover}/>}
          </div>
          <div className="stage-name"><span>{flow.title}</span>
            <span className="stage-arrow">{flow === selected ? <ArrowDown size={16}/> : <ArrowUpRight size={16}/>}</span>
          </div>
        </Link>
      ))}
    </nav>
    {!selected ? <p className="empty-line">该阶段暂未开放。 <Link href="/process">回到流程</Link></p> :
    <div id="record">
      <Story key={selected.id} stage={selected.id} outline={selected.sections.map((s,i) => ({title:s.title, depth:s.depth, number:numbers[i]}))}>
        <header className="case-header">
          <div className="case-kicker"><Route size={15}/> 阶段 {n(index)} <i/> {selected.sections.length ? "实践记录" : "阶段计划"}</div>
          <h2>{selected.title}</h2>
          {selected.summary && <p>{selected.summary}</p>}
        </header>
        {selected.sections.map((s,i) => <StoryEntry key={i} section={s} index={i} number={numbers[i]}/>)}
        {!selected.sections.length && <div className="case-plan">
          <span>本阶段暂未发布详细记录。</span>
          {first && <Link className="btn btn-primary" href={stageLink(first.id) + "#record"}>查看{first.title}<ChevronRight size={15}/></Link>}
        </div>}
        {references.length > 0 && <section className="flow-sources">
          <h3><CornerDownRight size={17}/> 关联资料</h3>
          {references.map((r,i) => <a key={i} href={r.url} target={r.url.startsWith("/") ? undefined : "_blank"} rel="noreferrer">
            <span>{n(i)}</span>{r.title}<ArrowUpRight size={16}/>
          </a>)}
        </section>}
        <footer className="case-end"><a href="#milestones"><ArrowUp size={15}/> 返回全部阶段</a>
          {next && !!selected.sections.length && <Link href={stageLink(next.id) + "#record"}>下一篇 · {next.title} <ChevronRight size={15}/></Link>}
        </footer>
      </Story>
    </div>}
  </div>;
}
