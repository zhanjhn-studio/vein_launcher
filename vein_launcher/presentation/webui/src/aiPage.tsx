import { useEffect, useRef, useState } from 'react';
import { on, rpc } from './bridge';

type ModItem = {
  slug: string; title: string; description: string; icon: string;
  downloads: number; author: string; url: string;
};

type Msg = {
  id: number;
  role: 'user' | 'assistant';
  content: string;
  reasoning?: string;
  tools?: { name: string; status: 'running' | 'done' | 'error' }[];
  mods?: ModItem[];
  error?: boolean;
};

type Session = { id: string; title: string; time: number; messages: Msg[] };

const STORE = 'vl.ai.sessions.v1';

function loadSessions(): Session[] {
  try {
    const raw = JSON.parse(localStorage.getItem(STORE) || '[]');
    return Array.isArray(raw) ? raw : [];
  } catch {
    return [];
  }
}

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function markdown(src: string): string {
  const blocks: string[] = [];
  let text = esc(src).replace(/```[\w+-]*\n([\s\S]*?)```/g, (_m, code: string) => {
    blocks.push(`<pre><code>${code}</code></pre>`);
    return `\u0000${blocks.length - 1}\u0000`;
  });
  text = text
    .replace(/^###### (.*)$/gm, '<h6>$1</h6>')
    .replace(/^##### (.*)$/gm, '<h5>$1</h5>')
    .replace(/^#### (.*)$/gm, '<h4>$1</h4>')
    .replace(/^### (.*)$/gm, '<h3>$1</h3>')
    .replace(/^## (.*)$/gm, '<h2>$1</h2>')
    .replace(/^# (.*)$/gm, '<h1>$1</h1>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>')
    .replace(/^[-*] (.*)$/gm, '<li>$1</li>')
    .replace(/\n/g, '<br/>');
  return text.replace(/\u0000(\d+)\u0000/g, (_m, i: string) => blocks[Number(i)] || '');
}

const QUICK = ['列出已安装版本', '检查 MLC 连接状态', '查看游戏运行状态', '搜索 Sodium 模组'];

export function AiPage({ notify }: { notify: (text: string) => void }) {
  const boot = useRef(loadSessions()).current;
  const [sessions, setSessions] = useState<Session[]>(boot);
  const [sessionId, setSessionId] = useState(boot[0]?.id || '');
  const [messages, setMessages] = useState<Msg[]>(boot[0]?.messages || []);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [online, setOnline] = useState<boolean | null>(null);
  const [statusText, setStatusText] = useState('');
  const seq = useRef(
    boot.reduce((max, s) => s.messages.reduce((m, x) => Math.max(m, x.id), max), 0),
  );
  const modelRef = useRef('qwen2.5vl:7b');
  const listRef = useRef<HTMLDivElement | null>(null);
  const inFlight = useRef(false);
  const activeId = useRef(0);
  const sessionRef = useRef(sessionId);

  useEffect(() => {
    sessionRef.current = sessionId;
  }, [sessionId]);

  const refreshStatus = () => {
    rpc<{ online?: boolean; default_model?: string; error?: string }>('ai.status', [])
      .then((d) => {
        setOnline(Boolean(d?.online));
        if (d?.default_model) modelRef.current = d.default_model;
        if (!d?.online) setStatusText(d?.error || 'AI 服务离线，稍后再试');
      })
      .catch((e) => {
        setOnline(false);
        setStatusText((e as Error).message);
      });
  };

  useEffect(() => {
    if (sessions.length === 0) {
      const s: Session = { id: `s${Date.now()}`, title: '新对话', time: Date.now(), messages: [] };
      setSessions([s]);
      setSessionId(s.id);
      try { localStorage.setItem(STORE, JSON.stringify([s])); } catch {}
    }
  }, []);

  useEffect(() => {
    refreshStatus();
    const timer = window.setInterval(refreshStatus, 30000);
    const off = on<any>('vein:ai', (ev) => {
      if (!ev) return;
      const id = activeId.current;
      if (ev.type === 'start') {
        setBusy(true);
        if (ev.reset) setMessages((prev) => prev.map((m) => (m.id === id ? { ...m, content: '', reasoning: '' } : m)));
        return;
      }
      if (ev.type === 'delta' || ev.type === 'reasoning') {
        setMessages((prev) => prev.map((m) => (m.id === id
          ? {
              ...m,
              content: ev.type === 'delta' ? m.content + (ev.text || '') : m.content,
              reasoning: ev.type === 'reasoning' ? (m.reasoning || '') + (ev.text || '') : m.reasoning,
            }
          : m)));
        return;
      }
      if (ev.type === 'mods') {
        setMessages((prev) => prev.map((m) => (m.id === id ? { ...m, mods: ev.items || [] } : m)));
        return;
      }
      if (ev.type === 'tool_start') {
        setMessages((prev) => prev.map((m) => (m.id === id
          ? { ...m, tools: [...(m.tools || []), { name: ev.name, status: 'running' }] }
          : m)));
        return;
      }
      if (ev.type === 'tool_done') {
        setMessages((prev) => prev.map((m) => {
          if (m.id !== id) return m;
          const tools = [...(m.tools || [])];
          for (let i = tools.length - 1; i >= 0; i -= 1) {
            if (tools[i].name === ev.name && tools[i].status === 'running') {
              tools[i] = { name: ev.name, status: 'done' };
              break;
            }
          }
          return { ...m, tools };
        }));
        return;
      }
      if (ev.type === 'done') {
        setBusy(false);
        return;
      }
      if (ev.type === 'error') {
        setBusy(false);
        setMessages((prev) => prev.map((m) => (m.id === id ? { ...m, error: true, content: m.content || ev.message || '请求失败' } : m)));
        notify(ev.message || 'AI 请求失败');
      }
    });
    return () => {
      off();
      window.clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    if (listRef.current) listRef.current.scrollTop = listRef.current.scrollHeight;
  }, [messages]);

  // 保存到当前会话
  useEffect(() => {
    const sid = sessionRef.current;
    if (!sid || !messages.length) return;
    setSessions((prev) => {
      const next = prev.map((s) => (s.id === sid ? { ...s, messages } : s));
      try { localStorage.setItem(STORE, JSON.stringify(next)); } catch {}
      return next;
    });
  }, [messages]);

  const newChat = () => {
    if (busy) return;
    const id = `s${Date.now()}`;
    const session: Session = { id, title: '新对话', time: Date.now(), messages: [] };
    const next = [session, ...sessions].slice(0, 30);
    setSessions(next);
    setSessionId(id);
    setMessages([]);
    try { localStorage.setItem(STORE, JSON.stringify(next)); } catch {}
  };

  const openSession = (id: string) => {
    if (busy) return;
    const s = sessions.find((x) => x.id === id);
    if (!s) return;
    setSessionId(id);
    setMessages(s.messages || []);
  };

  const exportChat = () => {
    const lines: string[] = ['# Vein Launcher AI 对话', ''];
    for (const m of messages) {
      lines.push(m.role === 'user' ? '## 你' : '## AI');
      if (m.reasoning) lines.push('> 思考过程：' + m.reasoning.replace(/\n/g, '\n> '), '');
      lines.push(m.content || '', '');
    }
    const blob = new Blob([lines.join('\n')], { type: 'text/markdown;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `vein-ai-${new Date().toISOString().slice(0, 10)}.md`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  };

  const stop = () => {
    rpc('ai.cancel', []).catch(() => {});
    inFlight.current = false;
    setBusy(false);
  };

  const send = async (preset?: string) => {
    const text = (preset ?? input).trim();
    if (!text || busy || inFlight.current) return;
    inFlight.current = true;
    setInput('');
    const userId = ++seq.current;
    const aiId = ++seq.current;
    activeId.current = aiId;
    setMessages((prev) => [...prev, { id: userId, role: 'user', content: text }, { id: aiId, role: 'assistant', content: '' }]);
    setSessions((prev) => prev.map((s) => (s.id === sessionRef.current && s.title === '新对话' ? { ...s, title: text.slice(0, 24) } : s)));
    setBusy(true);
    const history = messages
      .filter((m) => !m.error && (m.role === 'user' || m.role === 'assistant') && m.content)
      .map((m) => ({ role: m.role, content: m.content }))
      .concat([{ role: 'user', content: text }]);
    try {
      await rpc('ai.chat', [history, modelRef.current, 'full']);
    } catch (err) {
      setBusy(false);
      setMessages((prev) => prev.map((m) => (m.id === aiId ? { ...m, error: true, content: m.content || (err as Error).message } : m)));
      notify((err as Error).message);
    } finally {
      inFlight.current = false;
    }
  };

  return (
    <div className="ai-page">
      <div className="ai-head">
        <div>
          <h1>AI 助手</h1>
          <p>Vein Launcher 专用 · 自动执行</p>
        </div>
        <div className="ai-tools">
          <select value={sessionId} onChange={(e) => openSession(e.target.value)} disabled={busy} title="历史对话">
            <option value="" disabled>历史对话</option>
            {sessions.map((s) => (
              <option key={s.id} value={s.id}>{s.title || '新对话'}</option>
            ))}
          </select>
          <button className="btn" onClick={newChat} disabled={busy}>新对话</button>
          <button className="btn" onClick={exportChat} disabled={!messages.length}>导出</button>
        </div>
      </div>

      <div className="ai-quick">
        {QUICK.map((q) => (
          <button key={q} className="btn sm" onClick={() => send(q)} disabled={busy || online === false}>{q}</button>
        ))}
      </div>

      {online === false && (
        <div className="ai-offline">AI 服务当前不可用：{statusText || '无法连接模型服务'}。检查 Ollama 服务后再试。</div>
      )}

      <div className="ai-list" ref={listRef}>
        {messages.length === 0 && (
          <div className="ai-empty">
            <b>问点什么</b>
            <p>比如：「给我一组钻石」「把 Ctrl+Alt+3 设成钻石指令」「启动游戏」</p>
          </div>
        )}
        {messages.map((m) => (
          <div key={m.id} className={`ai-msg ${m.role} ${m.error ? 'error' : ''}`}>
            <div className="ai-avatar">{m.role === 'user' ? '你' : 'AI'}</div>
            <div className="ai-bubble">
              {m.role === 'assistant' && m.content && (
                <button className="ai-copy" onClick={() => navigator.clipboard?.writeText(m.content)}>复制</button>
              )}
              {m.reasoning && (
                <details className="ai-think">
                  <summary>思考过程</summary>
                  <pre>{m.reasoning}</pre>
                </details>
              )}
              {m.tools?.map((t, i) => (
                <div key={i} className={`ai-tool ${t.status}`}>
                  <span className="ai-tool-icon">⚙</span>
                  <span>{t.name}</span>
                  <em>{t.status === 'running' ? '执行中…' : '完成'}</em>
                </div>
              ))}
              {m.mods && m.mods.length > 0 && (
                <div className="ai-mod-grid">
                  {m.mods.map((mod) => (
                    <button key={mod.slug} className="ai-mod-card" onClick={() => rpc('app.openUrl', [mod.url]).catch(() => {})} title={mod.url}>
                      {mod.icon ? <img src={mod.icon} alt="" /> : <span className="ai-mod-icon">{mod.title.slice(0, 1)}</span>}
                      <span className="ai-mod-body">
                        <b>{mod.title}</b>
                        <em>{mod.downloads.toLocaleString()} 次下载 · {mod.author || 'Modrinth'}</em>
                        <small>{mod.description}</small>
                      </span>
                    </button>
                  ))}
                </div>
              )}
              {m.content ? (
                <div className="ai-md" dangerouslySetInnerHTML={{ __html: markdown(m.content) }} />
              ) : (
                !m.reasoning && <span className="ai-typing">思考中…</span>
              )}
            </div>
          </div>
        ))}
      </div>

      <div className="ai-composer">
        <textarea
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              send();
            }
          }}
          placeholder="给 AI 下指令，例如「给我一组钻石」「启动游戏」…"
          disabled={busy}
        />
        {busy ? (
          <button className="btn" onClick={stop}>停止</button>
        ) : (
          <button className="btn primary" onClick={() => send()} disabled={!input.trim() || online === false}>发送</button>
        )}
      </div>
    </div>
  );
}
