import { useCallback, useEffect, useRef, useState } from "react";
import "./GtsTalk.css";

const OWNER = "252756b8-8ba6-4701-a41f-812b5f5b6a8c";

export default function GtsTalk({ supabase, me }) {
  const owner = me.id === OWNER;
  const [open, setOpen] = useState(false);
  const [teachers, setTeachers] = useState([]);
  const [selected, setSelected] = useState(owner ? "" : OWNER);
  const [messages, setMessages] = useState([]);
  const [unread, setUnread] = useState([]);
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  const [sending, setSending] = useState(false);
  const end = useRef(null);

  useEffect(() => {
    if (!owner) return;
    supabase.from("teachers").select("id,name,active").neq("id", OWNER).order("name")
      .then(({ data, error: e }) => { if (e) setError("선생님 목록을 불러오지 못했습니다."); else setTeachers((data || []).filter(t => t.active !== false)); });
  }, [owner, supabase]);

  const refresh = useCallback(async () => {
    const unreadResult = await supabase.from("gts_talk_messages").select("id,sender_id,recipient_id")
      .eq("recipient_id", me.id).is("read_at", null).limit(1000);
    if (unreadResult.error) { setError("새 메시지를 확인하지 못했습니다. 잠시 후 다시 시도해 주세요."); return; }
    setUnread(unreadResult.data || []);
    if (!open || !selected) { setError(""); return; }
    const { data, error: e } = await supabase.from("gts_talk_messages").select("id,sender_id,recipient_id,body,created_at,read_at")
      .or(`and(sender_id.eq.${me.id},recipient_id.eq.${selected}),and(sender_id.eq.${selected},recipient_id.eq.${me.id})`)
      .order("created_at", { ascending: false }).limit(500);
    if (e) { setError("대화를 불러오지 못했습니다. 잠시 후 다시 시도해 주세요."); return; }
    setError("");
    setMessages((data || []).reverse());
    if (document.visibilityState === "visible") {
      const result = await supabase.rpc("gts_talk_mark_read", { other_user: selected });
      if (result.error) setError("읽음 상태를 저장하지 못했습니다.");
      else setUnread(current => current.filter(m => m.sender_id !== selected));
    }
  }, [supabase, me.id, open, selected]);
  useEffect(() => { const initial = window.setTimeout(refresh, 0); const timer = window.setInterval(refresh, 10000); return () => { window.clearTimeout(initial); window.clearInterval(timer); }; }, [refresh]);
  useEffect(() => { if (open && selected) end.current?.scrollIntoView({ block: "nearest" }); }, [open, selected, messages.length]);

  const send = async (event) => {
    event.preventDefault();
    const body = text.trim();
    if (!body || !selected || sending) return;
    setSending(true);
    const { error: e } = await supabase.from("gts_talk_messages").insert({ sender_id: me.id, recipient_id: selected, body });
    if (e) setError("메시지를 보내지 못했습니다. 다시 시도해 주세요.");
    else { setText(""); await refresh(); }
    setSending(false);
  };
  const conversation = messages.filter(m => m.sender_id === selected || m.recipient_id === selected);
  const name = owner ? teachers.find(t => t.id === selected)?.name : "GTS";
  return <>
    <button className="gts-talk-launch" onClick={() => setOpen(true)} type="button">💬 GTS 톡 {unread.length > 0 && <span className="gts-talk-badge">{unread.length}</span>}</button>
    {open && <div className="gts-talk-overlay" onClick={() => setOpen(false)}><section className="gts-talk" role="dialog" aria-modal="true" aria-label="GTS 톡" onClick={e => e.stopPropagation()}>
      <header><div><strong>💬 GTS 톡</strong><small>나와 상대방만 볼 수 있는 대화</small></div><button type="button" onClick={() => setOpen(false)} aria-label="닫기">×</button></header>
      <div className="gts-talk-layout">
        {owner && <aside><strong>선생님</strong>{teachers.map(t => <button type="button" key={t.id} className={selected === t.id ? "selected" : ""} onClick={() => setSelected(t.id)}>{t.name} {unread.some(m => m.sender_id === t.id) && <span className="gts-talk-badge">{unread.filter(m => m.sender_id === t.id).length}</span>}</button>)}</aside>}
        <div className="gts-talk-main">{selected ? <><div className="gts-talk-peer">{name || "선생님"}</div><div className="gts-talk-messages">{!conversation.length && <p className="gts-talk-empty">첫 메시지를 보내 대화를 시작해 보세요.</p>}{conversation.map(m => <div key={m.id} className={`gts-talk-row ${m.sender_id === me.id ? "mine" : ""}`}><div className="gts-talk-bubble">{m.body}</div><small>{new Date(m.created_at).toLocaleString("ko-KR", { month:"numeric", day:"numeric", hour:"numeric", minute:"2-digit" })}{m.sender_id === me.id ? (m.read_at ? " · 읽음" : " · 안 읽음") : ""}</small></div>)}<div ref={end}/></div><form onSubmit={send}><textarea value={text} onChange={e => setText(e.target.value)} maxLength={2000} placeholder="메시지를 입력하세요" aria-label="메시지"/><button disabled={!text.trim() || sending}>보내기</button></form></> : <p className="gts-talk-empty">대화할 선생님을 선택해 주세요.</p>}{error && <p className="gts-talk-error" role="alert">{error}</p>}</div>
      </div>
    </section></div>}
  </>;
}
