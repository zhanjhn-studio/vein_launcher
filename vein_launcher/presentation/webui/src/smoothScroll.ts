/* ------------------------------------------------------------
   平滑滚动（合成线程版）
   ------------------------------------------------------------
   坑：之前用 requestAnimationFrame 每帧写 scrollTop，会让主线程
   强制重栅格化；叠加页面里的 backdrop-filter / drop-shadow，
   QtWebEngine 上表现为一卡一卡。

   现在改为：
   - 不逐帧写 scrollTop，改用 CSS 的平滑滚动能力
   - 只做「滚轮增量 -> scrollBy({behavior:'smooth'})」的轻量转发
   - 连续滚动时合并增量，避免打断上一次平滑动画
   ------------------------------------------------------------ */

const SCROLLABLE = [
  '.main-body',
  '.pane',
  '.list',
  '.log-body',
  '.ver-list',
  '.setup-content',
  '.scan-body',
  '.cbw-stage',
  '.cbw-modal-body',
  '.msg-list',
  '.chat-list',
  '.table-wrap',
  '.modal-body',
].join(',');

/** 每个容器累积的待滚动增量 */
const pending = new WeakMap<HTMLElement, number>();
const rafIds = new WeakMap<HTMLElement, number>();

function findScrollable(from: HTMLElement | null): HTMLElement | null {
  let el: HTMLElement | null = from;
  while (el && el !== document.body) {
    if (el.matches(SCROLLABLE) && el.scrollHeight > el.clientHeight + 2) return el;
    el = el.parentElement;
  }
  return null;
}

function flush(el: HTMLElement): void {
  const delta = pending.get(el) ?? 0;
  pending.delete(el);
  rafIds.delete(el);
  if (!delta) return;
  // 交给浏览器合成线程，不逐帧干预
  el.scrollBy({ top: delta, behavior: 'smooth' });
}

function enqueue(el: HTMLElement, delta: number): void {
  const prev = pending.get(el) ?? 0;
  pending.set(el, prev + delta);
  // 同一帧内多次滚轮合并成一次，减少动画重启
  if (!rafIds.has(el)) {
    const id = requestAnimationFrame(() => flush(el));
    rafIds.set(el, id);
  }
}

let attached = false;

/** 挂载平滑滚动（幂等） */
export function initSmoothScroll(): void {
  if (attached) return;
  attached = true;

  // 尊重系统「减少动效」
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)');
  if (reduce.matches) return;

  window.addEventListener(
    'wheel',
    (event: WheelEvent) => {
      if (event.ctrlKey) return;                       // 交给缩放
      if (Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return; // 横向滚动不处理

      const target = event.target as HTMLElement | null;
      if (!target) return;
      if (target.closest('input, textarea, select, [contenteditable="true"]')) return;

      const box = findScrollable(target);
      if (!box) return;

      // 归一化不同 deltaMode（行 / 页）
      let dy = event.deltaY;
      if (event.deltaMode === 1) dy *= 18;        // 行
      else if (event.deltaMode === 2) dy *= box.clientHeight * 0.9; // 页

      // 边界放行，避免滚动被吃掉
      const max = box.scrollHeight - box.clientHeight;
      const next = box.scrollTop + dy;
      if ((next <= 0 && dy < 0) || (next >= max && dy > 0)) return;

      event.preventDefault();
      enqueue(box, dy);
    },
    { passive: false },
  );
}