import {useEffect,useRef,useState} from 'react';
import {BookOpen,ArrowLeft,Volume2,Pause,RefreshCw} from 'lucide-react';
import {lessonScriptSupabase} from './lessonScriptSupabase.js';
import './CoachScriptLibrary.css';
const ROOT='https://gtsforkids.com/teachcoach/api/company-scripts';
async function request(path='',signal){const {data:{session}}=await lessonScriptSupabase.auth.getSession();if(!session)throw Error('회사 사이트에 다시 로그인해 주세요.');const r=await fetch(ROOT+path,{headers:{Authorization:'Bearer '+session.access_token},signal});if(!r.ok){let data;try{data=await r.json()}catch{}throw Error(data?.error||'대본을 불러오지 못했어요. 잠시 후 다시 시도해 주세요.')}return r;}
export default function CoachScriptLibrary({onBack}){
 const [data,setData]=useState(null),[error,setError]=useState(''),[revision,setRevision]=useState(0),[tab,setTab]=useState('lessons'),[id,setId]=useState(''),[phase,setPhase]=useState(0),[active,setActive]=useState(''),[busy,setBusy]=useState('');
 const audio=useRef(null),url=useRef(''),abort=useRef(null),generation=useRef(0);
 function stop(){generation.current++;abort.current?.abort();abort.current=null;audio.current?.pause();audio.current=null;if(url.current)URL.revokeObjectURL(url.current);url.current='';setActive('');setBusy('');}
 useEffect(()=>{const c=new AbortController();setData(null);setError('');request('',c.signal).then(r=>r.json()).then(d=>{if(!c.signal.aborted)setData(d)}).catch(e=>{if(!c.signal.aborted)setError(e.message)});return()=>c.abort()},[revision]);
 useEffect(()=>()=>{abort.current?.abort();audio.current?.pause();if(url.current)URL.revokeObjectURL(url.current)},[]);
 useEffect(()=>{const cancel=()=>{audio.current?.pause();setActive('')};window.addEventListener('pagehide',cancel);return()=>window.removeEventListener('pagehide',cancel)},[]);
 async function play(key){if(active===key||busy===key){stop();return}stop();const n=generation.current;const c=new AbortController();abort.current=c;setBusy(key);const a=new Audio();audio.current=a;a.setAttribute('playsinline','');try{const r=await request('/audio?key='+encodeURIComponent(key),c.signal);const blob=await r.blob();if(c.signal.aborted||generation.current!==n)return;url.current=URL.createObjectURL(blob);a.src=url.current;a.onended=stop;await a.play();if(generation.current===n){setActive(key);setBusy('')}}catch(e){if(!c.signal.aborted){stop();setError(e.message||'음성을 재생하지 못했어요.')}}}
 const list=data?.[tab]??[],lesson=list.find(l=>l.id===id)??list[0],part=lesson?.phases[phase]??lesson?.phases[0];
 function choose(fn){stop();setError('');fn()}
 return <section className="coach-library">
  <button className="coach-back" onClick={onBack}><ArrowLeft size={16}/>교구 대본으로</button>
  <header className="coach-library-heading"><div><span>GTS COACH · ENGLISH SCRIPTS</span><h1>한 수업을 함께 연습해요.</h1><p>인사부터 마무리까지, 말과 동작을 단계별로 익혀보세요.</p></div><BookOpen size={36} strokeWidth={1.3}/></header>
  <nav className="coach-tabs" aria-label="대본 종류">{[['lessons','수업 연습대본'],['actual','실제 수업대본']].map(([key,label])=><button key={key} aria-pressed={tab===key} onClick={()=>choose(()=>{setTab(key);setId('');setPhase(0)})}>{label}</button>)}</nav>
  {error&&<div role="alert" className="coach-error">{error}<button onClick={()=>{stop();setRevision(v=>v+1)}}><RefreshCw size={14}/>다시 불러오기</button></div>}
  {!data&&!error&&<p role="status">수업대본을 불러오고 있어요…</p>}
  {data&&<><div className="coach-lesson-choices" aria-label="수업 선택">{list.map(l=><button key={l.id} aria-pressed={lesson?.id===l.id} onClick={()=>choose(()=>{setId(l.id);setPhase(0)})}><strong>{l.title}</strong><small>{l.focus}</small></button>)}</div>
  {lesson&&<><div className="coach-lesson-meta"><h2>{lesson.title}</h2>{lesson.materials&&<p><b>교구</b> {lesson.materials}</p>}{lesson.setup&&<p><b>준비</b> {lesson.setup}</p>}</div>
  <nav className="coach-phase-choices" aria-label="수업 단계">{lesson.phases.map((p,i)=><button key={i} aria-pressed={part===p} onClick={()=>choose(()=>setPhase(i))}><span>0{i+1}</span>{p.title}</button>)}</nav>
  {part&&<div className="coach-phase-content"><h2>{part.title}</h2>{part.purpose&&<p className="coach-purpose">{part.purpose}</p>}{part.scenes.map((scene,s)=><section key={s} className="coach-scene"><h3>{scene.title}</h3>{scene.turns.map((t,i)=><article key={i} className={'coach-turn '+(active===t.audioKey?'is-playing':'')}><div className="coach-turn-heading"><span>{t.kind==='response'?'CALL AND RESPONSE':'TEACHER'}</span>{t.audioKey&&<button aria-label="예시 음성 듣기" aria-pressed={active===t.audioKey} disabled={Boolean(busy&&busy!==t.audioKey)} onClick={()=>play(t.audioKey)}>{active===t.audioKey?<Pause size={15}/>:<Volume2 size={15}/>} {busy===t.audioKey?'불러오는 중':active===t.audioKey?'멈추기':'듣기'}</button>}</div><p className="coach-teacher" lang="en">{t.teacher}</p>{t.child&&<div className="coach-child"><span>CHILDREN</span><p>{t.child}</p></div>}{t.action&&<p className="coach-action">{t.action}</p>}</article>)}</section>)}{part.rescue?.length>0&&<aside className="coach-rescue"><h3>이럴 때는 이렇게</h3>{part.rescue.map((r,i)=><div key={i}><strong>{r.situation}</strong><p lang="en">{r.say}</p><small>{r.action}</small></div>)}</aside>}</div>}
  </>}{!list.length&&<p>등록된 대본이 없습니다.</p>}</>}
 </section>
}
