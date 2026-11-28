export type Theme = 'account' | 'dark' | 'light' | 'clear' | 'glass' | 'system';

import { rpc } from './bridge';

const KEY = 'vl.theme';

function resolved(theme: Theme): 'dark' | 'light' {
  if (theme === 'system') {
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  return theme === 'light' ? 'light' : 'dark';
}

/** 把解析后的主题同步给原生窗口标题栏。无桥时静默跳过。 */
function syncNativeTitleBar(base: 'dark' | 'light'): void {
  void rpc('ui.titleTheme', [base]).catch(() => {});
}

export function applyTheme(theme: Theme): void {
  localStorage.setItem(KEY, theme);
  const base = resolved(theme);
  document.documentElement.dataset.theme = base;
  document.documentElement.dataset.skin = theme === 'account' || theme === 'glass' ? theme : '';
  document.documentElement.dataset.transparent = theme === 'clear' ? 'on' : 'off';
  syncNativeTitleBar(base);
}

export function currentTheme(): Theme {
  const saved = localStorage.getItem(KEY) as Theme | null;
  // 默认使用 account 深色纹理主题，用户可自行切换。
  return saved === 'dark' || saved === 'light' || saved === 'clear' || saved === 'glass' || saved === 'system'
    ? saved
    : 'account';
}

export function initTheme(): Theme {
  const theme = currentTheme();
  applyTheme(theme);
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
    if (currentTheme() === 'system') applyTheme('system');
  });
  return theme;
}
