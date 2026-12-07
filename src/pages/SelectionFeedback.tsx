import { useEffect, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { useWorkbenchSession } from "./WorkbenchSession";
import { loginRouteFor } from "./workbench-navigation";
import { publicSelectionPath, type PublicSelection } from "./public-content-source";
import { WorkbenchError, type WorkbenchApi } from "./workbench-api";
import type { CreationReceipt, Evaluation } from "./content-feedback-types";
import "./content-feedback.css";

export const reasonLabels: Record<string, string> = {
  clear: "讲解清楚", well_supported: "证据充分", factual_error: "事实错误",
  missing_condition: "缺少条件", citation_mismatch: "引用不符", hard_to_follow: "难以理解", other: "其他",
};
export const emptyEvaluation: Evaluation = { rating: "helpful", reason: null, note: "" };
const reasons = { helpful: ["clear", "well_supported"], problem: ["factual_error", "missing_condition", "citation_mismatch", "hard_to_follow", "other"] };

export function EvaluationForm({ initial, save, label }: {
  initial: Evaluation; save: (value: Evaluation) => Promise<void>; label: string;
}) {
  const [value, setValue] = useState(initial), [busy, setBusy] = useState(false), [error, setError] = useState("");
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true); setError("");
    try { await save(value); }
    catch (e) { setError(e instanceof Error ? e.message : "提交失败，请重试。"); }
    finally { setBusy(false); }
  }
  return <form onSubmit={submit} className="feedback-form"><fieldset disabled={busy}>
    <legend>内容评价</legend>
    <label>评价<select value={value.rating} onChange={e => setValue({ ...value, rating: e.target.value as Evaluation["rating"], reason: null })}>
      <option value="helpful">有帮助</option><option value="problem">存在问题</option></select></label>
    <label>原因<select required={value.rating === "problem"} value={value.reason || ""} onChange={e => setValue({ ...value, reason: e.target.value || null })}>
      <option value="">{value.rating === "problem" ? "请选择原因" : "可选"}</option>
      {reasons[value.rating].map(r => <option key={r} value={r}>{reasonLabels[r]}</option>)}</select></label>
    <label>补充说明<textarea value={value.note} maxLength={4000} required={value.reason === "other"} onChange={e => setValue({ ...value, note: e.target.value })} /></label>
    <button disabled={busy || (value.reason === "other" && !value.note.trim())}>{busy ? "正在保存…" : label}</button>
    </fieldset>{error && <p role="alert">{error}</p>}</form>;
}

type SubmissionState = "checking" | "form" | "retry" | "received" | "deleted" | "unavailable";

function receiptId(receipt: CreationReceipt): string {
  if (!receipt || receipt.revision !== 1 || typeof receipt.id !== "string" ||
      !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(receipt.id)) {
    throw new Error("提交回执不完整，请重新核对。");
  }
  return receipt.id;
}

export function FeedbackSubmission({ api, owner, selection }: {
  api: WorkbenchApi; owner: string; selection: PublicSelection;
}) {
  // Canonical coordinates contain no excerpt, evaluation or private note.
  const slot = "feedback:v1:" + JSON.stringify([owner, selection.target.dailyReportId, selection.target.anchor]);
  const [phase, setPhase] = useState<SubmissionState>("checking");
  const [receipt, setReceipt] = useState(""), [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    async function reconcile() {
      setPhase("checking"); setError("");
      try {
        const key = sessionStorage.getItem(slot);
        if (!key) { setPhase("form"); return; }
        const data = await api.feedback<CreationReceipt>("receipt", "GET", undefined, key, undefined, controller.signal);
        if (!controller.signal.aborted) { setReceipt(receiptId(data)); setPhase("received"); }
      } catch (e) {
        if (controller.signal.aborted) return;
        if (e instanceof WorkbenchError && e.code === "receipt_not_found") setPhase("retry");
        else if (e instanceof WorkbenchError && e.code === "feedback_deleted") setPhase("deleted");
        else { setPhase("unavailable"); setError("无法核对上次提交，请检查网络和浏览器会话存储后重试。"); }
      }
    }
    void reconcile();
    return () => controller.abort();
  }, [api, slot, attempt]);

  function startNew() {
    try { sessionStorage.removeItem(slot); setReceipt(""); setError(""); setPhase("form"); }
    catch { setError("浏览器会话存储不可用，请恢复后重试。"); }
  }
  return <>
    {phase === "checking" && <p role="status">正在核对提交回执…</p>}
    {phase === "received" && <p role="status">已收到反馈。<Link to={"/feedback?id=" + receipt}>查看我的反馈</Link></p>}
    {phase === "deleted" && <p role="status">上次提交的反馈已删除。</p>}
    {(phase === "received" || phase === "deleted") && <button onClick={startNew}>再次评价这段内容</button>}
    {phase === "retry" && <p>尚未查到上次提交的回执。请核对评价和说明后重试。</p>}
    {(phase === "form" || phase === "retry") && <EvaluationForm initial={emptyEvaluation}
      label={phase === "retry" ? "继续上次提交" : "提交反馈"} save={async value => {
      setError("");
      let key: string;
      try {
        key = sessionStorage.getItem(slot) || crypto.randomUUID();
        sessionStorage.setItem(slot, key);
      } catch { throw new Error("无法保存重试标识，请允许浏览器使用会话存储后提交。"); }
      try {
        const result = await api.feedback<CreationReceipt>("items", "POST",
          {target: selection.target, highlightText: selection.highlightText, ...value}, key);
        setReceipt(receiptId(result)); setError(""); setPhase("received");
      } catch (e) {
        setError("可核对上次提交结果。");
        throw e;
      }
    }} />}
    {error && <p role="alert">{error} <button onClick={() => setAttempt(n => n + 1)}>核对回执</button></p>}
  </>;
}

export function SelectionFeedback({ selection, preview, disabled = false }: { selection: PublicSelection; preview: boolean; disabled?: boolean }) {
  const state = useWorkbenchSession();
  const [panel, setPanel] = useState<"initial" | "open" | "closed">("initial");
  const open = panel === "open";
  return <div className="selection-feedback">
    <button type="button" disabled={disabled} aria-expanded={open} onClick={() => setPanel(open ? "closed" : "open")}>反馈意见</button>
    {panel !== "initial" && <div hidden={!open}>{preview ? <p>公开预览仅展示选文。真实提交请进入工作台。</p>
      : !state?.session ? <Link to={loginRouteFor(publicSelectionPath(selection.target))}>登录后反馈</Link>
      : state.session.member.role === "viewer" ? <p>当前账号仅可查看。</p>
      : <FeedbackSubmission api={state.api} owner={state.session.member.user_id} selection={selection} />}</div>}
  </div>;
}
