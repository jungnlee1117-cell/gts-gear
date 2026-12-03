import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import "./TeacherMessages.css";

const OWNER = "252756b8-8ba6-4701-a41f-812b5f5b6a8c";
const todayKst = () => new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Seoul", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
function reminderDue(message, today) {
  if (!message.scheduled_on || message.reminder_read_at || !message.read_at) return false;
  const reminder = new Date(`${message.scheduled_on}T00:00:00Z`);
  reminder.setUTCDate(reminder.getUTCDate() - 7);
  return today >= reminder.toISOString().slice(0, 10) && today <= message.scheduled_on;
}

// Store the title and message together within the existing private notice field.
const TITLE_PREFIX = "[GTS Notice] ";
function readNotice(value) {
  const separator = value.indexOf("\n");
  if (!value.startsWith(TITLE_PREFIX) || separator < 0) return { title: "", body: value };
  return { title: value.slice(TITLE_PREFIX.length, separator), body: value.slice(separator + 1) };
}

function NoticeCopy({ value }) {
  const { title, body } = readNotice(value);
  return <>{title && <p><strong>{title}</strong></p>}{body && <p>{body}</p>}</>;
}

export function TeacherMessagePopup({ supabase, me }) {
  const [pending, setPending] = useState([]);
  const [dismissed, setDismissed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!me?.id || me.id === OWNER) return;
    let cancelled = false;
    supabase.from("gts_talk_messages").select("id,body,scheduled_on,read_at,reminder_read_at,created_at")
      .eq("recipient_id", me.id).eq("is_notice", true).order("created_at", { ascending: true }).limit(1000)
      .then(({ data, error: e }) => {
        if (cancelled) return;
        if (e) { setError("안내를 불러오지 못했습니다. 새로고침해 주세요."); return; }
        const today = todayKst();
        setPending((data || []).filter(m => !m.read_at || reminderDue(m, today)));
      });
    return () => { cancelled = true; };
  }, [supabase, me?.id]);
  const message = pending[0];
  const copy = readNotice(message?.body || "");
  if (dismissed || (!message && !error)) return null;
  async function confirm() {
    if (busy) return;
    setBusy(true); setError("");
    const { error: e } = await supabase.rpc("gts_notice_confirm", { notice_id: message.id });
    if (e) setError("확인을 저장하지 못했습니다. 다시 눌러 주세요.");
    else setPending(current => current.filter(m => m.id !== message.id));
    setBusy(false);
  }
  return createPortal(<div className="teacher-notice-overlay teacher-notice-overlay--popup"><section className="teacher-notice-popup" role="dialog" aria-modal="true" aria-labelledby="teacher-notice-title">
    <button className="teacher-notice-close" type="button" onClick={() => setDismissed(true)} aria-label="안내 닫기">×</button>
    <h2 id="teacher-notice-title">{copy.title || (message?.read_at ? "GTS Reminder" : "GTS Notice")}</h2>
    {message?.scheduled_on && <p className="teacher-notice-date">일정 <strong>{message.scheduled_on.replaceAll("-", ". ")}</strong></p>}
    {copy.body && <p className="teacher-notice-body">{copy.body}</p>}
    {pending.length > 1 && <small className="teacher-notice-count">확인할 안내 {pending.length}개</small>}
    {error && <p role="alert" className="teacher-notice-error">{error}</p>}
    {message && <button className="teacher-notice-confirm" type="button" onClick={confirm} disabled={busy}>확인</button>}
    {!message && error && <button className="teacher-notice-confirm" type="button" onClick={() => window.location.reload()}>새로고침</button>}
  </section></div>, document.body);
}

export function TeacherNoticeManager({ supabase, me }) {
  const [open, setOpen] = useState(false);
  const [teachers, setTeachers] = useState([]);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState([]);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [date, setDate] = useState("");
  const [items, setItems] = useState([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function load() {
    const [t, m] = await Promise.all([
      supabase.from("teachers").select("id,name,active").neq("id", OWNER).order("name"),
      supabase.from("gts_talk_messages").select("id,recipient_id,body,scheduled_on,read_at,reminder_read_at,created_at").eq("sender_id", OWNER).eq("is_notice", true).order("created_at", { ascending: false }).limit(500),
    ]);
    if (t.error || m.error) { setError("목록을 불러오지 못했습니다. 다시 열어 주세요."); return; }
    setTeachers((t.data || []).filter(x => x.active !== false)); setItems(m.data || []); setError("");
  }
  useEffect(() => { if (open) { const timer = window.setTimeout(load, 0); return () => window.clearTimeout(timer); } }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  if (me?.id !== OWNER) return null;
  async function send(e) {
    e.preventDefault();
    if (!title.trim() || !selected.length || busy) return;
    if (date && date < todayKst()) { setError("일정 날짜는 오늘 이후로 선택해 주세요."); return; }
    setBusy(true); setError("");
    const rows = selected.map(id => ({ sender_id: me.id, recipient_id: id, body: TITLE_PREFIX + title.trim() + "\n" + body.trim(), scheduled_on: date || null, is_notice: true }));
    const { error: err } = await supabase.from("gts_talk_messages").insert(rows);
    if (err) setError("안내를 저장하지 못했습니다. 다시 시도해 주세요.");
    else { setTitle(""); setBody(""); setDate(""); setSelected([]); await load(); }
    setBusy(false);
  }
  return <><button className="teacher-notice-launch" onClick={() => setOpen(true)}>📨 선생님 안내</button>
    {open && createPortal(<div className="teacher-notice-overlay teacher-notice-overlay--manager"><section className="teacher-notice-manager" role="dialog" aria-modal="true" aria-label="선생님 안내 관리">
      <header><div><h2>선생님 안내</h2><p>로그인할 때 안내를 보여주고 확인 여부를 확인합니다.</p></div><button type="button" onClick={() => setOpen(false)} aria-label="닫기">×</button></header>
      <div className="teacher-notice-manager-content"><form onSubmit={send}>
        <details className="teacher-notice-picker">
          <summary>받는 선생님 ({selected.length}명)</summary>
          <input type="search" value={query} onChange={e => setQuery(e.target.value)} placeholder="이름 검색" aria-label="선생님 이름 검색"/>

        <div className="teacher-notice-recipients">{teachers.filter(t => t.name.includes(query.trim())).map(t => <label key={t.id}><input type="checkbox" checked={selected.includes(t.id)} onChange={e => setSelected(s => e.target.checked ? [...s, t.id] : s.filter(x => x !== t.id))}/>{t.name}</label>)}</div>
        </details>
        <small>{teachers.filter(t => selected.includes(t.id)).map(t => t.name).join(", ")}</small>
        <label htmlFor="notice-heading">Title</label>
        <input id="notice-heading" value={title} onChange={e => setTitle(e.target.value)} maxLength={80} required placeholder="예: 교구 수량 확인 부탁드려요"/>
        <label htmlFor="notice-body">Notice <span>Optional</span></label><textarea id="notice-body" value={body} onChange={e => setBody(e.target.value)} maxLength={1900} placeholder="예: 이번 주 미팅에 참석할 수 있는지 알려 주세요."/>
        <label htmlFor="notice-date">Event Date <span>Optional</span></label><input id="notice-date" type="date" value={date} min={todayKst()} onChange={e => setDate(e.target.value)}/><small>날짜를 넣으면 일정 7일 전부터 다시 안내합니다. 7일 이내에 처음 확인하면 별도 재알림은 없습니다.</small>
        {error && <p className="teacher-notice-error" role="alert">{error}</p>}
        <button className="teacher-notice-submit" disabled={busy || !title.trim() || !selected.length}>안내 등록</button>
      </form><div className="teacher-notice-history"><h3>보낸 안내와 확인 현황</h3>{!items.length && <p>등록한 안내가 없습니다.</p>}{items.map(m => <article key={m.id}><strong>{teachers.find(t => t.id === m.recipient_id)?.name || "선생님"}</strong><span className={m.read_at ? "confirmed" : "waiting"}>{m.read_at ? "확인함" : "확인 전"}</span><NoticeCopy value={m.body}/><small>{m.scheduled_on ? `일정 ${m.scheduled_on} · ` : ""}{new Date(m.created_at).toLocaleDateString("ko-KR")} 등록{m.reminder_read_at ? " · 일정 재확인함" : ""}</small></article>)}</div></div>
    </section></div>, document.body)}
  </>;
}


export function PersonalNoticeArchive({ supabase, teacherId }) {
  const [result, setResult] = useState(null);
  useEffect(() => {
    let active = true;
    supabase.from("gts_talk_messages").select("id,body,scheduled_on,read_at,created_at")
      .eq("recipient_id", teacherId).eq("is_notice", true)
      .order("created_at", { ascending: false }).limit(100)
      .then(({ data, error }) => { if (active) setResult({ data, error }); });
    return () => { active = false; };
  }, [supabase, teacherId]);
  return <details className="teacher-notice-archive">
    <summary>내 공지{result?.data?.length ? ` (${result.data.length})` : ""}</summary>
    {result?.error && <p>내 공지를 불러오지 못했습니다.</p>}
    {result?.data?.length === 0 && <p>받은 개인 공지가 없습니다.</p>}
    {result?.data?.map(notice => <article key={notice.id}>
      <small>{new Date(notice.created_at).toLocaleDateString("ko-KR", { timeZone: "Asia/Seoul" })} · {notice.read_at ? "확인함" : "확인 전"}</small>
      <NoticeCopy value={notice.body}/>
      {notice.scheduled_on && <small>Event Date · {notice.scheduled_on}</small>}
    </article>)}
  </details>;
}
