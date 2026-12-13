import { useEffect, useRef, useState } from 'react';
import { api } from '../../utils/api';

const JOB_NAMES = {
  reviewer: 'Checks the photo', costar: 'Joins the review', closer: 'Has the last word',
  announcer: 'Reads chores out', commenter: 'Comments on chores', submit_lines: 'Line when Submit is pressed',
};

/** "Try it": about 10 sample lines through the real workflow, with audio. Tests the SAVED character. */
export default function TestRunPanel({ characterId, dirty }) {
  const [job, setJob] = useState(null);
  const [err, setErr] = useState('');
  const timer = useRef(null);

  useEffect(() => () => clearInterval(timer.current), []);

  async function start() {
    setErr(''); setJob({ status: 'running', samples: [], total: 10 });
    try {
      const { job_id } = await api.post(`/characters/${characterId}/test`, {});
      clearInterval(timer.current);
      timer.current = setInterval(async () => {
        try {
          const j = await api.get(`/characters/test/${job_id}`);
          setJob(j);
          if (j.status !== 'running') clearInterval(timer.current);
        } catch (e) { setErr(e.message); clearInterval(timer.current); }
      }, 1500);
    } catch (e) { setErr(e.message); setJob(null); }
  }

  const running = job?.status === 'running';
  return (
    <div>
      <div style={{ fontSize: '.85rem', color: 'var(--text2)', marginBottom: '.5rem' }}>
        Makes about 10 sample lines the same way the real app does, speaks each in this character's voice, and flags anything that breaks a rule.
        Nothing is saved to any chore. It uses the voice service, which has a small cost per line.
      </div>
      {dirty && <div style={{ fontSize: '.82rem', color: 'var(--warning)', marginBottom: '.4rem' }}>You have unsaved changes. Save first: the test uses the saved version.</div>}
      <button className="btn btn-primary" disabled={running || dirty} onClick={start}>
        {running ? `Working… ${job.samples.length}/${job.total || 10}` : '▶ Run the test'}
      </button>
      {err && <div style={{ color: 'var(--danger)', fontSize: '.85rem', marginTop: '.4rem' }}>{err}</div>}
      {job?.error && <div style={{ color: 'var(--danger)', fontSize: '.85rem', marginTop: '.4rem' }}>{job.error}</div>}
      {job?.status === 'done' && (
        <div style={{ marginTop: '.6rem', fontWeight: 700, color: job.failed ? 'var(--warning)' : 'var(--success)' }}>
          {job.clean} of {job.samples.length} clean{job.failed ? `, ${job.failed} need a look` : ' 🎉'}
        </div>
      )}
      <div style={{ display: 'flex', flexDirection: 'column', gap: '.5rem', marginTop: '.6rem' }}>
        {(job?.samples || []).map(s => (
          <div key={s.n} style={{ background: 'var(--surface2)', border: `1px solid ${s.ok ? 'var(--border)' : 'var(--warning)'}`, borderRadius: 8, padding: '.5rem .65rem' }}>
            <div style={{ fontSize: '.72rem', color: 'var(--text3)' }}>{s.n}. {JOB_NAMES[s.job] || s.job} · {s.input}</div>
            <div style={{ margin: '.2rem 0' }}>{s.text || <em>(no line)</em>}</div>
            {s.audio_url && <audio controls preload="none" src={s.audio_url} style={{ width: '100%', height: 32 }} />}
            {s.flags.map((f, i) => <div key={i} style={{ fontSize: '.78rem', color: 'var(--warning)' }}>⚠ {f}</div>)}
          </div>
        ))}
      </div>
    </div>
  );
}
