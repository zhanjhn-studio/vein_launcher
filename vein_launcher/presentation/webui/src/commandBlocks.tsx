/* ============================================================
   命令方块工作区 v3
   入口卡片 / 网格画布 / 随手长按轮盘 / 可调格子 / 红石连线
   ============================================================ */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { rpc } from './bridge';

export type CellKind = 'redstone_block' | 'redstone' | 'command';
export type BlockMode = 'impulse' | 'repeat' | 'chain';

export interface CircuitNode {
  id: string;
  cx: number;
  cy: number;
  kind: CellKind;
  label: string;
  command: string;
  mode: BlockMode;
  conditional: boolean;
  alwaysActive: boolean;
}

export interface Workspace {
  id: string;
  name: string;
  cols: number;
  rows: number;
  nodes: CircuitNode[];
  hotkey: string;
}

const WS_KEY = 'vl.commandblock.v3';
const ACTIVE_KEY = 'vl.commandblock.active.v3';

const newId = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/* ------------------------------------------------------------ 持久化 */

function blankWorkspace(name: string): Workspace {
  return { id: newId(), name, cols: 14, rows: 9, nodes: [], hotkey: '' };
}

function sampleWorkspace(): Workspace {
  const rb: CircuitNode = {
    id: newId(), cx: 1, cy: 2, kind: 'redstone_block', label: '红石块',
    command: '', mode: 'impulse', conditional: false, alwaysActive: true,
  };
  const cmd: CircuitNode = {
    id: newId(), cx: 5, cy: 2, kind: 'command', label: '欢迎消息',
    command: '/say 欢迎来到 Vein', mode: 'impulse', conditional: false, alwaysActive: false,
  };
  // 中间铺红石粉连起来
  const dust: CircuitNode[] = [2, 3, 4].map((cx) => ({
    id: newId(), cx, cy: 2, kind: 'redstone' as CellKind, label: '',
    command: '', mode: 'impulse', conditional: false, alwaysActive: false,
  }));
  return {
    id: newId(), name: '示例回路', cols: 14, rows: 9, hotkey: '',
    nodes: [rb, ...dust, cmd],
  };
}

export function loadWorkspaces(): { list: Workspace[]; activeId: string } {
  try {
    const raw = localStorage.getItem(WS_KEY);
    if (raw) {
      const p = JSON.parse(raw);
      if (Array.isArray(p?.list) && p.list.length) {
        return { list: p.list, activeId: localStorage.getItem(ACTIVE_KEY) || p.list[0].id };
      }
    }
  } catch { /* 回退示例 */ }
  const s = sampleWorkspace();
  return { list: [s], activeId: s.id };
}

export function saveWorkspaces(list: Workspace[], activeId: string): void {
  try {
    localStorage.setItem(WS_KEY, JSON.stringify({ list }));
    localStorage.setItem(ACTIVE_KEY, activeId);
  } catch { /* ignore */ }
}

/* ------------------------------------------------------------ 贴图 */

export function cellTexture(node: CircuitNode): string {
  if (node.kind === 'redstone_block') return 'icons/mc_redstone_block.png';
  if (node.kind === 'redstone') return 'icons/mc_redstone_dust_dot.png';
  if (node.mode === 'chain') return 'icons/mc_chain_command_block.png';
  if (node.mode === 'repeat') return 'icons/mc_repeating_command_block.png';
  return 'icons/mc_command_block.png';
}

/* ------------------------------------------------------------ 执行计划 */

export function buildPlan(ws: Workspace): CircuitNode[] {
  const at = new Map<string, CircuitNode>();
  ws.nodes.forEach((n) => at.set(`${n.cx},${n.cy}`, n));

  const powered = new Set<string>();
  // 电源：红石块 + 保持开启的命令方块
  const seeds = ws.nodes.filter(
    (n) => n.kind === 'redstone_block' || (n.kind === 'command' && n.alwaysActive),
  );

  // 从电源向四邻扩散（红石粉传导）
  const queue = seeds.map((n) => ({ cx: n.cx, cy: n.cy }));
  while (queue.length) {
    const cur = queue.shift()!;
    const key = `${cur.cx},${cur.cy}`;
    if (powered.has(key)) continue;
    powered.add(key);
    const n = at.get(key);
    if (!n) continue;
    // 只有红石粉能继续传导
    if (n.kind === 'redstone' || n.kind === 'redstone_block') {
      queue.push({ cx: cur.cx + 1, cy: cur.cy });
      queue.push({ cx: cur.cx - 1, cy: cur.cy });
      queue.push({ cx: cur.cx, cy: cur.cy + 1 });
      queue.push({ cx: cur.cx, cy: cur.cy - 1 });
    }
  }

  const order: CircuitNode[] = [];
  // 保持开启的先执行（自供能）
  ws.nodes.forEach((n) => {
    if (n.kind === 'command' && n.alwaysActive) order.push(n);
  });
  // 被红石通电的先脉冲后连锁
  const powerd = ws.nodes.filter(
    (n) => n.kind === 'command' && !n.alwaysActive && powered.has(`${n.cx},${n.cy}`),
  );
  powerd.sort((a, b) => (a.mode === 'chain' ? 1 : 0) - (b.mode === 'chain' ? 1 : 0));
  powerd.forEach((n) => order.push(n));

  return order;
}

/* ============================================================
   入口卡片
   ============================================================ */

export function CommandBlockEntryCard({
  onOpen,
  count,
}: {
  onOpen: () => void;
  count: number;
}) {
  return (
    <button className="cb-entry" onClick={onOpen}>
      <img className="cb-entry-icon" src="icons/mc_command_block.png" alt="" />
      <div className="cb-entry-body">
        <b>命令方块工作区</b>
        <span>网格摆放 · 红石连线 · MLC 执行</span>
      </div>
      <span className="cb-entry-count">{count} 个工作区</span>
      <span className="cb-entry-arrow">›</span>
    </button>
  );
}

/* ============================================================
   工作区面板
   ============================================================ */

interface Props {
  agent: { ok?: boolean; inGame?: boolean; disabled?: boolean } | null;
  notify: (text: string) => void;
  onClose: () => void;
}

const MIN_CELL = 40;
const MAX_CELL = 96;

export function CommandBlockWorkbench({ agent, notify, onClose }: Props) {
  const boot = useRef(loadWorkspaces()).current;
  const [list, setList] = useState<Workspace[]>(boot.list);
  const [activeId, setActiveId] = useState(boot.activeId);
  const [cell, setCell] = useState(56);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [note, setNote] = useState('');
  const [renaming, setRenaming] = useState(false);

  // 轮盘：位置 + 当前高亮项
  const [wheel, setWheel] = useState<{
    cx: number; cy: number; x: number; y: number; active: number;
  } | null>(null);
  const holdTimer = useRef<number | undefined>(undefined);
  const startPt = useRef<{ x: number; y: number } | null>(null);
  const gridRef = useRef<HTMLDivElement>(null);

  const ws = useMemo(() => list.find((w) => w.id === activeId) ?? list[0], [list, activeId]);

  useEffect(() => { saveWorkspaces(list, activeId); }, [list, activeId]);

  const patch = useCallback((p: Partial<Workspace>) => {
    setList((prev) => prev.map((w) => (w.id === ws.id ? { ...w, ...p } : w)));
  }, [ws?.id]);

  const at = useCallback(
    (cx: number, cy: number) => ws?.nodes.find((n) => n.cx === cx && n.cy === cy) ?? null,
    [ws],
  );

  const plan = useMemo(() => (ws ? buildPlan(ws) : []), [ws]);
  const editing = ws?.nodes.find((n) => n.id === editingId) ?? null;

  /* ---------------- 轮盘：随手长按 + 上滑选择 ---------------- */

  const WHEEL_ITEMS: Array<{ kind: CellKind; label: string; icon: string }> = [
    { kind: 'command', label: '命令方块', icon: 'icons/mc_command_block.png' },
    { kind: 'redstone_block', label: '红石块', icon: 'icons/mc_redstone_block.png' },
    { kind: 'redstone', label: '红石', icon: 'icons/mc_redstone_dust_dot.png' },
  ];

  const place = (kind: CellKind, cx: number, cy: number) => {
    const existing = at(cx, cy);
    if (existing) {
      patch({ nodes: ws.nodes.map((n) => (n.id === existing.id ? { ...n, kind } : n)) });
    } else {
      patch({
        nodes: [...ws.nodes, {
          id: newId(), cx, cy, kind,
          label: kind === 'command' ? '新命令' : kind === 'redstone_block' ? '红石块' : '',
          command: kind === 'command' ? '/say Hello' : '',
          mode: 'impulse', conditional: false,
          alwaysActive: kind === 'redstone_block',
        }],
      });
    }
  };

  const beginHold = (e: React.PointerEvent, cx: number, cy: number) => {
    if (e.button !== 0) return;
    const rect = gridRef.current?.getBoundingClientRect();
    if (!rect) return;
    startPt.current = { x: e.clientX, y: e.clientY };
    const px = e.clientX - rect.left;
    const py = e.clientY - rect.top;
    holdTimer.current = window.setTimeout(() => {
      setWheel({ cx, cy, x: px, y: py, active: 0 });
    }, 220);
  };

  const moveHold = (e: React.PointerEvent) => {
    if (!wheel) {
      // 还没弹出：移动过多则取消长按
      if (startPt.current) {
        const d = Math.hypot(e.clientX - startPt.current.x, e.clientY - startPt.current.y);
        if (d > 12) { window.clearTimeout(holdTimer.current); startPt.current = null; }
      }
      return;
    }
    // 已弹出：按滑动方向选中
    const rect = gridRef.current?.getBoundingClientRect();
    if (!rect) return;
    const dx = e.clientX - rect.left - wheel.x;
    const dy = e.clientY - rect.top - wheel.y;
    const dist = Math.hypot(dx, dy);
    if (dist < 18) { setWheel({ ...wheel, active: -1 }); return; }
    // 方向角（0=上 顺时针）
    const ang = Math.atan2(dx, -dy) * 180 / Math.PI;
    const norm = (ang + 360) % 360;
    let idx: number;
    if (norm < 60 || norm >= 300) idx = 0;        // 上 -> 命令方块
    else if (norm < 180) idx = 1;                  // 右 -> 红石块
    else idx = 2;                                  // 左/下 -> 红石
    setWheel({ ...wheel, active: idx });
  };

  const endHold = () => {
    window.clearTimeout(holdTimer.current);
    startPt.current = null;
    if (wheel) {
      if (wheel.active >= 0) place(WHEEL_ITEMS[wheel.active].kind, wheel.cx, wheel.cy);
      setWheel(null);
    }
  };

  /* ---------------- 导出 / 导入 ---------------- */

  const exportWs = () => {
    if (!ws) return;
    const esc = (s: string) => s.replace(/\|/g, '\\|').replace(/\n/g, ' ');
    const lines = [
      '# veincommand v3',
      `# workspace ${ws.name}`,
      `# grid ${ws.cols}x${ws.rows}`,
      '',
      '[blocks]',
    ];
    ws.nodes.forEach((n) => lines.push([
      n.cx, n.cy, n.kind,
      n.kind === 'command' ? n.mode : '-',
      n.conditional ? 1 : 0, n.alwaysActive ? 1 : 0,
      esc(n.label), esc(n.command),
    ].join('|')));
    lines.push('');
    const blob = new Blob([lines.join('\n')], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${ws.name || 'circuit'}.veincommand`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    notify(`已导出「${ws.name}」`);
  };

  const importWs = (file: File) => {
    const r = new FileReader();
    r.onload = () => {
      try {
        const parsed = parseVeinCommand(String(r.result || ''));
        if (!parsed.nodes.length) throw new Error('文件里没有方块');
        patch({ nodes: parsed.nodes, cols: parsed.cols || ws.cols, rows: parsed.rows || ws.rows });
        setNote(`已导入 ${parsed.nodes.length} 个方块`);
        notify('导入成功');
      } catch (e) {
        notify(`导入失败：${(e as Error).message}`);
      }
    };
    r.readAsText(file, 'utf-8');
  };

  /* ---------------- 执行 ---------------- */

  const run = async () => {
    if (!plan.length) { notify('没有可执行的命令方块'); return; }
    setRunning(true);
    setNote('MLC 执行中…');
    let sent = 0;
    let prevOk = true;
    try {
      for (const n of plan) {
        if (n.conditional && !prevOk) continue;
        const cmd = n.command.trim();
        if (!cmd) continue;
        try {
          await rpc('mlc.agentChat', [cmd.startsWith('/') ? cmd : `/${cmd}`, 0]);
          prevOk = true; sent += 1;
        } catch (e) {
          prevOk = false;
          throw new Error(`${n.label || '命令方块'}：${(e as Error).message}`);
        }
      }
      setNote(`已发送 ${sent} 条`);
      notify(`执行完成：${sent} 条`);
    } catch (e) {
      setNote(`失败：${(e as Error).message}`);
    } finally {
      setRunning(false);
    }
  };

  /* ---------------- 快捷键 ---------------- */

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).matches('input, textarea, select')) return;
      if (/^F\d{1,2}$/.test(e.key)) {
        const hit = list.find((w) => w.hotkey === e.key);
        if (hit) { e.preventDefault(); setActiveId(hit.id); notify(`切换到「${hit.name}」`); }
      }
      if (e.key === 'Escape') { setWheel(null); onClose(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [list, notify, onClose]);

  if (!ws) return null;

  const gsize = cell;
  const W = ws.cols * gsize;
  const H = ws.rows * gsize;

  /* ---------- 红石连线路径（相邻红石自动连接） ---------- */
  const dustSet = new Set(
    ws.nodes.filter((n) => n.kind === 'redstone').map((n) => `${n.cx},${n.cy}`),
  );
  const has = (cx: number, cy: number) => dustSet.has(`${cx},${cy}`);

  return (
    <section className="cbw">
      <header className="cbw-head">
        <button className="cbw-back" onClick={onClose} title="返回工具列表">‹</button>
        <div className="cbw-title">
          <h2>命令方块工作区</h2>
          <span className="cbw-sub">{ws.cols}×{ws.rows} · {ws.nodes.length} 个方块</span>
        </div>

        <div className="cbw-toolbar">
          <select className="cbw-select" value={ws.id} onChange={(e) => setActiveId(e.target.value)}>
            {list.map((w) => (
              <option key={w.id} value={w.id}>{w.name}{w.hotkey ? ` (${w.hotkey})` : ''}</option>
            ))}
          </select>
          <button className="cbw-btn" onClick={() => {
            const nw = blankWorkspace(`工作区 ${list.length + 1}`);
            setList((p) => [...p, nw]); setActiveId(nw.id);
          }}>新建</button>
          <button className="cbw-btn" onClick={() => setRenaming((v) => !v)}>重命名</button>
          <button className="cbw-btn danger" disabled={list.length <= 1} onClick={() => {
            if (list.length <= 1) return;
            const rest = list.filter((w) => w.id !== ws.id);
            setList(rest); setActiveId(rest[0].id);
          }}>删除</button>
          <span className="cbw-div" />
          <button className="cbw-btn" onClick={exportWs}>导出</button>
          <label className="cbw-btn" style={{ cursor: 'pointer' }}>
            导入
            <input type="file" accept=".veincommand,.txt" style={{ display: 'none' }}
              onChange={(e) => { const f = e.target.files?.[0]; if (f) importWs(f); e.target.value = ''; }} />
          </label>
          <span className="cbw-spacer" />
          <button className="cbw-btn primary" disabled={running || agent?.ok === false} onClick={run}>
            {running ? '执行中…' : `执行 (${plan.length})`}
          </button>
        </div>

        {renaming && (
          <input className="cbw-rename" autoFocus defaultValue={ws.name}
            onBlur={(e) => { patch({ name: e.target.value.trim() || ws.name }); setRenaming(false); }}
            onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }} />
        )}

        {/* 网格尺寸 + 格子大小 */}
        <div className="cbw-settings">
          <label>列
            <input type="number" min={6} max={30} value={ws.cols}
              onChange={(e) => patch({ cols: Math.min(30, Math.max(6, +e.target.value || 14)) })} />
          </label>
          <label>行
            <input type="number" min={4} max={24} value={ws.rows}
              onChange={(e) => patch({ rows: Math.min(24, Math.max(4, +e.target.value || 9)) })} />
          </label>
          <label className="cbw-range">格子
            <input type="range" min={MIN_CELL} max={MAX_CELL} value={cell}
              onChange={(e) => setCell(+e.target.value)} />
            <b>{cell}px</b>
          </label>
          <span className="cbw-spacer" />
          {ws.hotkey
            ? <span className="cbw-hotkey">快捷键 {ws.hotkey}</span>
            : <button className="cbw-btn tiny" onClick={() => {
                const used = new Set(list.map((w) => w.hotkey).filter(Boolean));
                const free = Array.from({ length: 12 }, (_, i) => `F${i + 1}`).find((k) => !used.has(k));
                if (!free) { notify('F1-F12 已满'); return; }
                patch({ hotkey: free }); notify(`已绑定 ${free}`);
              }}>绑定快捷键</button>}
        </div>
      </header>

      <div className="cbw-stage">
        <div
          className="cbw-grid"
          ref={gridRef}
          style={{ width: W, height: H, backgroundSize: `${gsize}px ${gsize}px` }}
          onPointerDown={(e) => {
            const t = e.target as HTMLElement;
            const cellEl = t.closest('[data-cx]') as HTMLElement | null;
            if (!cellEl) return;
            beginHold(e, +cellEl.dataset.cx!, +cellEl.dataset.cy!);
          }}
          onPointerMove={moveHold}
          onPointerUp={endHold}
          onPointerLeave={() => { window.clearTimeout(holdTimer.current); }}
          onClick={() => { if (!wheel) setWheel(null); }}
        >
          {/* 红石粉连线：相邻格子自动连成一条 */}
          <svg className="cbw-wires" width={W} height={H}>
            {ws.nodes.filter((n) => n.kind === 'redstone').map((n) => {
              const cx = n.cx * gsize + gsize / 2;
              const cy = n.cy * gsize + gsize / 2;
              const l = has(n.cx - 1, n.cy), r = has(n.cx + 1, n.cy);
              const u = has(n.cx, n.cy - 1), d = has(n.cx, n.cy + 1);
              const w = Math.max(6, gsize * 0.16);
              const arm = gsize * 0.5;
              return (
                <g key={n.id} className="cbw-dust">
                  {(u || d || l || r) ? (
                    <>
                      {(l || r) && <rect x={n.cx * gsize} y={cy - w / 2} width={gsize} height={w} rx={2} />}
                      {(u || d) && <rect x={cx - w / 2} y={n.cy * gsize} width={w} height={gsize} rx={2} />}
                    </>
                  ) : (
                    <rect x={cx - w * 0.9} y={cy - w * 0.9} width={w * 1.8} height={w * 1.8} rx={2} />
                  )}
                </g>
              );
            })}
          </svg>

          {/* 格子 */}
          {Array.from({ length: ws.rows }).flatMap((_, cy) =>
            Array.from({ length: ws.cols }).map((__, cx) => {
              const node = at(cx, cy);
              return (
                <div
                  key={`${cx}-${cy}`}
                  className="cbw-cell"
                  data-cx={cx}
                  data-cy={cy}
                  style={{ left: cx * gsize, top: cy * gsize, width: gsize, height: gsize }}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    const n = at(cx, cy);
                    if (n?.kind === 'command') setEditingId(n.id);
                  }}
                >
                  {node && node.kind !== 'redstone' && (
                    <img className="cbw-block" src={cellTexture(node)} alt="" draggable={false} />
                  )}
                </div>
              );
            }),
          )}

          {/* 轮盘：出现在指针处 */}
          {wheel && (
            <div className="cbw-wheel" style={{ left: wheel.x, top: wheel.y }}>
              {WHEEL_ITEMS.map((it, i) => {
                const ang = (i * 120 - 90) * Math.PI / 180;
                const r = 56;
                return (
                  <div
                    key={it.kind}
                    className={`cbw-wheel-item ${wheel.active === i ? 'on' : ''}`}
                    style={{ transform: `translate(${Math.cos(ang) * r - 24}px, ${Math.sin(ang) * r - 24}px)` }}
                  >
                    <img src={it.icon} alt="" draggable={false} />
                    <span>{it.label}</span>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* 编辑弹窗 */}
      {editing && (
        <div className="cbw-modal-mask" onClick={(e) => e.target === e.currentTarget && setEditingId(null)}>
          <div className="cbw-modal" role="dialog" aria-modal="true">
            <header className="cbw-modal-head">
              <b>命令方块</b>
              <span className="cbw-cellpos">({editing.cx}, {editing.cy})</span>
              <button className="cbw-modal-x" onClick={() => setEditingId(null)}>✕</button>
            </header>
            <div className="cbw-modal-body">
              <label className="cbw-field">
                <span>方块类型</span>
                <div className="cbw-modes">
                  {([['impulse', '脉冲', '触发一次'], ['repeat', '循环', '重复执行'], ['chain', '连锁', '跟随上一个']] as const).map(([m, t, dsc]) => (
                    <button key={m} className={`cbw-mode ${editing.mode === m ? 'on' : ''} ${m}`}
                      onClick={() => patch({ nodes: ws.nodes.map((n) => n.id === editing.id ? { ...n, mode: m } : n) })}>
                      <b>{t}</b><small>{dsc}</small>
                    </button>
                  ))}
                </div>
              </label>
              <label className="cbw-field">
                <span>命令</span>
                <textarea className="cbw-input cbw-cmd" value={editing.command} spellCheck={false}
                  onChange={(e) => patch({ nodes: ws.nodes.map((n) => n.id === editing.id ? { ...n, command: e.target.value } : n) })} />
              </label>
              <label className="cbw-check">
                <input type="checkbox" checked={editing.alwaysActive}
                  onChange={(e) => patch({ nodes: ws.nodes.map((n) => n.id === editing.id ? { ...n, alwaysActive: e.target.checked } : n) })} />
                保持开启 <small>{editing.alwaysActive ? '自带信号，无需红石' : '需要红石激活'}</small>
              </label>
              <label className="cbw-check">
                <input type="checkbox" checked={editing.conditional}
                  onChange={(e) => patch({ nodes: ws.nodes.map((n) => n.id === editing.id ? { ...n, conditional: e.target.checked } : n) })} />
                有条件 <small>{editing.conditional ? '前一个失败则跳过' : '始终执行'}</small>
              </label>
              <label className="cbw-field">
                <span>备注</span>
                <input className="cbw-input" value={editing.label}
                  onChange={(e) => patch({ nodes: ws.nodes.map((n) => n.id === editing.id ? { ...n, label: e.target.value } : n) })} />
              </label>
            </div>
            <footer className="cbw-modal-foot">
              <button className="cbw-btn danger" onClick={() => {
                patch({ nodes: ws.nodes.filter((n) => n.id !== editing.id) });
                setEditingId(null);
              }}>删除</button>
              <span className="cbw-spacer" />
              <button className="cbw-btn primary" onClick={() => setEditingId(null)}>完成</button>
            </footer>
          </div>
        </div>
      )}

      <footer className="cbw-status">
        <span>{ws.nodes.length} 方块</span>
        <span className="cbw-hint">长按随手滑动选方块 · 右键命令方块编辑</span>
        <span className="cbw-spacer" />
        {note && <span className="cbw-note">{note}</span>}
      </footer>
    </section>
  );
}

/* ------------------------------------------------------------ 解析 */

export function parseVeinCommand(text: string): {
  nodes: CircuitNode[]; cols: number; rows: number;
} {
  const nodes: CircuitNode[] = [];
  let cols = 0, rows = 0, section = '';

  const split = (line: string) => {
    const out: string[] = []; let cur = '';
    for (let i = 0; i < line.length; i += 1) {
      if (line[i] === '\\' && line[i + 1] === '|') { cur += '|'; i += 1; }
      else if (line[i] === '|') { out.push(cur); cur = ''; }
      else cur += line[i];
    }
    out.push(cur);
    return out;
  };

  text.split(/\r?\n/).forEach((raw) => {
    const line = raw.trim();
    if (!line) return;
    const gm = line.match(/^#\s*grid\s+(\d+)x(\d+)/i);
    if (gm) { cols = +gm[1]; rows = +gm[2]; return; }
    if (line.startsWith('#')) return;
    if (line.startsWith('[')) { section = line.replace(/[[\]]/g, '').toLowerCase(); return; }
    if (section === 'blocks') {
      const p = split(line);
      if (p.length < 6) return;
      let cx = Number(p[0]) || 0, cy = Number(p[1]) || 0;
      cols = Math.max(cols, cx + 1);
      rows = Math.max(rows, cy + 1);
      nodes.push({
        cx, cy,
        kind: (p[2] === 'redstone_block' || p[2] === 'redstone' ? p[2] : 'command') as CellKind,
        mode: (['impulse', 'repeat', 'chain'].includes(p[3]) ? p[3] : 'impulse') as BlockMode,
        conditional: p[4] === '1',
        alwaysActive: p[5] === '1',
        id: newId(),
        label: p[6] ?? '',
        command: p[7] ?? '',
      });
    }
  });

  return { nodes, cols: Math.max(cols, 6), rows: Math.max(rows, 4) };
}