import React, { useEffect, useState } from 'react';
import { rpc } from './bridge';
import type { AppInfo, JavaRuntime } from './types';
import { applyTheme, currentTheme, Theme } from './theme';
import { currentLang, setLang as applyLang, type Lang } from './i18n';
import { LayuiProgress } from './ui';
import { clearWallpaper, importWallpaper, savePrefs, usePrefs } from './prefs';
import { ACCENT_PRESETS, currentAccent } from './accent';
import { getUiCustom, setUiCustom } from './uiCustom';

interface AccountRow {
  id: string;
  username: string;
  selected?: boolean;
  type?: string;
  uuid?: string;
  online?: boolean;
}

export function SettingsPage({ notify }: { notify: (text: string) => void }) {
  const [info, setInfo] = useState<AppInfo | null>(null);
  const [runtimes, setRuntimes] = useState<JavaRuntime[]>([]);
  const [javaBusy, setJavaBusy] = useState(0);
  const [javaMsg, setJavaMsg] = useState('');
  const [mcDir, setMcDir] = useState('');
  const [theme, setTheme] = useState<Theme>(currentTheme());
  const [uiC, setUiCState] = useState(getUiCustom());
  const [accounts, setAccounts] = useState<AccountRow[]>([]);
  const [newName, setNewName] = useState('');
  const [msId, setMsId] = useState('');
  const [msAuthority, setMsAuthority] = useState('common');
  const [msCode, setMsCode] = useState('');
  const [msBusy, setMsBusy] = useState(false);
  const [lsEmail, setLsEmail] = useState('');
  const [lsPassword, setLsPassword] = useState('');
  const [lsBusy, setLsBusy] = useState(false);
  const [lsMsg, setLsMsg] = useState('');
  const [lang, setLangState] = useState<Lang>(currentLang());
  const [update, setUpdate] = useState<{
    available: boolean;
    current?: string;
    version?: string;
    notes?: string;
    html_url?: string;
    error?: string;
    assets?: { name: string; size: number; url: string }[];
  } | null>(null);
  const [updateBusy, setUpdateBusy] = useState('');
  const [updateMsg, setUpdateMsg] = useState('');
  const [updatePct, setUpdatePct] = useState(0);
  const [downloaded, setDownloaded] = useState('');
  const prefs = usePrefs();
  const [idleDraft, setIdleDraft] = useState(String(prefs.idleSeconds));
  const [wallBusy, setWallBusy] = useState(false);

  useEffect(() => {
    setIdleDraft(String(prefs.idleSeconds));
  }, [prefs.idleSeconds]);

  /** 切主色：立即写配置并重绘 CSS 变量 */
  const changeAccent = async (hex: string) => {
    try {
      const next = await savePrefs({ accent: hex });
      notify(hex ? `主色已切换：${next.accent || hex}` : '已恢复默认主色');
    } catch (err) {
      notify(`Failed: ${(err as Error).message}`);
    }
  };

  const toggleCompact = async () => {
    try {
      const next = await savePrefs({ compactMode: !prefs.compactMode });
      notify(next.compactMode ? 'Compact mode on' : 'Compact mode off');
    } catch (err) {
      notify(`Failed: ${(err as Error).message}`);
    }
  };

  const commitIdle = async () => {
    const parsed = Number.parseInt(idleDraft, 10);
    const seconds = Number.isFinite(parsed) ? Math.max(0, Math.min(3600, parsed)) : 60;
    setIdleDraft(String(seconds));
    try {
      await savePrefs({ idleSeconds: seconds });
    } catch (err) {
      notify(`Failed: ${(err as Error).message}`);
    }
  };

  const pickWallpaper = async () => {
    setWallBusy(true);
    try {
      const next = await importWallpaper();
      if (next) notify('Wallpaper updated');
    } catch (err) {
      notify(`Import failed: ${(err as Error).message}`);
    } finally {
      setWallBusy(false);
    }
  };

  const dropWallpaper = async () => {
    try {
      await clearWallpaper();
      notify('Wallpaper removed');
    } catch (err) {
      notify(`Failed: ${(err as Error).message}`);
    }
  };

  const reloadAccounts = () =>
    rpc<AccountRow[]>('accounts.list').then(setAccounts).catch(() => {});

  useEffect(() => {
    rpc<AppInfo>('app.info').then(setInfo).catch(() => {});
    rpc<{ path: string }>('minecraft.getDir')
      .then((r) => setMcDir(r.path))
      .catch(() => {});
    reloadAccounts();
    rpc<{ client_id: string }>('accounts.msClientId')
      .then((r) => setMsId(r.client_id))
      .catch(() => {});
    rpc<{ authority: string }>('accounts.msAuthority')
      .then((r) => setMsAuthority(r.authority || 'common'))
      .catch(() => {});
  }, []);

  const detect = async () => {
    try {
      setRuntimes(await rpc<JavaRuntime[]>('java.detect'));
    } catch (err) {
      notify(`Detect failed: ${(err as Error).message}`);
    }
  };

  const installJava = async (major: number) => {
    setJavaBusy(major);
    setJavaMsg(`Installing Java ${major}…`);
    try {
      const r = await rpc<{ path: string; downloaded: boolean }>('java.ensure', [major]);
      setJavaMsg(`Java ${major}: ${r.path} (${r.downloaded ? 'downloaded' : 'existing'})`);
    } catch (err) {
      setJavaMsg(`Java ${major} failed: ${(err as Error).message}`);
    } finally {
      setJavaBusy(0);
    }
  };

  const startMicrosoft = async () => {
    setMsBusy(true);
    setMsCode('Requesting device code…');
    try {
      await rpc('accounts.msClientId', [msId]);
      await rpc('accounts.msAuthority', [msAuthority]);
      const info = await rpc<{ device_code: string; user_code: string; verification_uri: string }>(
        'accounts.msStart'
      );
      setMsCode(`Open ${info.verification_uri} and enter code ${info.user_code}`);
      const account = await rpc<{ username: string }>('accounts.msLogin', [info.device_code]);
      setMsCode(`Signed in as ${account.username}`);
      await reloadAccounts();
    } catch (err) {
      setMsCode(`Microsoft login failed: ${(err as Error).message}`);
    } finally {
      setMsBusy(false);
    }
  };

  const checkUpdates = async () => {
    setUpdateBusy('check');
    setUpdateMsg('');
    try {
      const info = await rpc<typeof update>('update.latest');
      setUpdate(info as never);
    } catch (err) {
      setUpdateMsg((err as Error).message);
    } finally {
      setUpdateBusy('');
    }
  };

  const downloadUpdate = async () => {
    const asset =
      update?.assets?.find((a) => /\.(zip|exe|msi)$/i.test(a.name)) || update?.assets?.[0];
    if (!asset) {
      setUpdateMsg('This release has no downloadable file');
      return;
    }
    setUpdateBusy('download');
    setUpdatePct(0);
    setUpdateMsg(`Downloading ${asset.name}…`);
    const timer = window.setInterval(async () => {
      try {
        const list = await rpc<Array<{ id: string; done: number; total: number }>>('downloads.list');
        const task = list.find((t) => t.id === 'update');
        if (task && task.total) setUpdatePct(Math.round((task.done / task.total) * 100));
      } catch {
        /* ignore */
      }
    }, 700);
    try {
      const result = await rpc<{ path: string }>('update.download', [asset.url, asset.name]);
      setDownloaded(result.path);
      setUpdatePct(100);
      setUpdateMsg(`Downloaded to ${result.path}`);
    } catch (err) {
      setUpdateMsg((err as Error).message);
    } finally {
      window.clearInterval(timer);
      setUpdateBusy('');
    }
  };

  const installUpdate = async () => {
    if (!downloaded) return;
    setUpdateBusy('install');
    try {
      const result = await rpc<{ started: boolean; kind: string; path: string }>('update.install', [
        downloaded,
      ]);
      setUpdateMsg(
        result.started
          ? 'Update unpacked — follow the installer / open the extracted folder.'
          : `Cannot apply automatically, file at ${result.path}`
      );
    } catch (err) {
      setUpdateMsg((err as Error).message);
    } finally {
      setUpdateBusy('');
    }
  };

  const startLittleSkin = async () => {
    setLsBusy(true);
    setLsMsg('Signing in to LittleSkin…');
    try {
      const account = await rpc<{ username: string }>('accounts.littleSkin', [
        '',
        lsEmail.trim(),
        lsPassword,
      ]);
      setLsPassword('');
      setLsMsg(`Signed in as ${account.username}`);
      await reloadAccounts();
    } catch (err) {
      setLsMsg(`LittleSkin login failed: ${(err as Error).message}`);
    } finally {
      setLsBusy(false);
    }
  };

  return (
    <div className="page-shell">
      <div className="page-head">
        <h1>Settings</h1>
        <span className="muted">Grouped sections</span>
      </div>

      <div className="accordion">
        <details className="acc-item" open>
          <summary><span className="settings-section-icon"><i className="layui-icon layui-icon-theme" /></span><span><b>Appearance</b><small>Theme, colors and layout</small></span><i className="layui-icon layui-icon-down settings-chevron" /></summary>
          <div className="acc-body">
            <div className="kv">
              <span>Theme</span>
              <b>
                <select
                  value={theme}
                  onChange={(e) => {
                    const next = e.target.value as Theme;
                    setTheme(next);
                    applyTheme(next);
                  }}
                >
                  <option value="account">Account（默认）</option>
                  <option value="dark">Dark</option>
                  <option value="light">Light</option>
                  <option value="clear">Clear</option>
                  <option value="glass">透明毛玻璃</option>
                  <option value="system">System</option>
                </select>
              </b>
            </div>
            <div className="setting-block">
              <div className="setting-label">Accent color</div>
              <div className="accent-row">
                {ACCENT_PRESETS.map((color) => (
                  <button
                    key={color}
                    className={`accent-dot ${prefs.accent.toLowerCase() === color ? 'active' : ''}`}
                    style={{ background: color, color }}
                    title={color}
                    onClick={() => changeAccent(color)}
                  />
                ))}
                <input
                  type="color"
                  className="accent-picker"
                  value={prefs.accent || currentAccent()}
                  onChange={(e) => changeAccent(e.target.value)}
                />
                <button className="btn sm ghost" onClick={() => changeAccent('')}>
                  默认
                </button>
              </div>
              <p className="muted" style={{ margin: '8px 0 0' }}>
                主色会套用到按钮、选中态、进度条与强调文字；点色块即时生效，「默认」恢复内置配色。
              </p>
            </div>
            <div className="setting-block">
              <div className="setting-label">界面自定义</div>
              <div className="kv" style={{ marginTop: 6 }}>
                <span>圆角</span>
                <b>
                  <select
                    value={uiC.radius}
                    onChange={(e) => {
                      setUiCustom({ radius: e.target.value as any });
                      setUiCState(getUiCustom());
                    }}
                  >
                    <option value="small">小</option>
                    <option value="medium">中</option>
                    <option value="large">大</option>
                  </select>
                </b>
              </div>
              <div className="kv">
                <span>界面缩放</span>
                <b>
                  <select
                    value={uiC.zoom}
                    onChange={(e) => {
                      setUiCustom({ zoom: e.target.value as any });
                      setUiCState(getUiCustom());
                    }}
                  >
                    <option value="95">95%</option>
                    <option value="100">100%</option>
                    <option value="105">105%</option>
                  </select>
                </b>
              </div>
              <div className="kv">
                <span>动效</span>
                <b>
                  <select
                    value={uiC.motion}
                    onChange={(e) => {
                      setUiCustom({ motion: e.target.value as any });
                      setUiCState(getUiCustom());
                    }}
                  >
                    <option value="on">开启</option>
                    <option value="off">关闭</option>
                  </select>
                </b>
              </div>
            </div>
            <div className="kv">
              <span>Language</span>
              <b>
                <select
                  value={lang}
                  onChange={(e) => {
                    const next = e.target.value as Lang;
                    setLangState(next);
                    applyLang(next);
                  }}
                >
                  <option value="en">English</option>
                  <option value="zh">Chinese (Simplified)</option>
                </select>
              </b>
            </div>
            <div className="kv">
              <span>Reduce animation &amp; blur</span>
              <b>
                <button
                  className={`btn sm ${prefs.reduceFx === false ? 'primary' : ''}`}
                  onClick={async () => {
                    const next = await savePrefs({ reduceFx: prefs.reduceFx === false });
                    notify(next.reduceFx === false ? 'Effects restored' : 'Effects reduced');
                  }}
                >
                  {prefs.reduceFx === false ? 'Off' : 'On'}
                </button>
              </b>
            </div>
            <p className="muted" style={{ margin: '-4px 0 8px' }}>
              Disables backdrop blur and looping animations. Recommended if the window flickers.
            </p>
            <div className="kv">
              <span>Compact mode</span>
              <b>
                <button
                  className={`btn sm ${prefs.compactMode ? 'primary' : ''}`}
                  onClick={toggleCompact}
                >
                  {prefs.compactMode ? 'On' : 'Off'}
                </button>
              </b>
            </div>
            <p className="muted" style={{ margin: '-4px 0 8px' }}>
              Hides the sidebar; a translucent handle on the left edge slides it back in. Clicking a
              page closes it again.
            </p>
            <div className="kv">
              <span>Fade out after idle</span>
              <b>
                <input
                  className="input"
                  style={{ width: 92 }}
                  type="number"
                  min={0}
                  max={3600}
                  value={idleDraft}
                  onChange={(e) => setIdleDraft(e.target.value)}
                  onBlur={commitIdle}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                  }}
                />
                <span className="muted" style={{ marginLeft: 8 }}>seconds</span>
              </b>
            </div>
            <p className="muted" style={{ margin: '-4px 0 8px' }}>
              On the Launch page, the whole UI fades to transparent after this many seconds without
              mouse, keyboard, wheel or touch input; any input brings it back. 0 turns it off
              (default 60).
            </p>
            <div className="kv">
              <span>Wallpaper</span>
              <b>
                <button className="btn sm" onClick={pickWallpaper} disabled={wallBusy}>
                  {wallBusy ? 'Importing…' : prefs.wallpaper ? 'Change…' : 'Import…'}
                </button>
                {prefs.wallpaper && (
                  <button className="btn sm ghost" style={{ marginLeft: 6 }} onClick={dropWallpaper}>
                    Remove
                  </button>
                )}
              </b>
            </div>
            <p className="muted" style={{ margin: '-4px 0 8px' }}>
              PNG / JPG / WEBP / GIF / BMP / MP4 / WEBM. The file is copied into the launcher data
              folder, so moving the original afterwards is safe.
            </p>
            {prefs.wallpaper && (
              <div className="wall-preview-wrap">
                {prefs.wallpaper.kind === 'video' ? (
                  <video
                    className="wall-preview"
                    src={prefs.wallpaper.url}
                    muted
                    loop
                    autoPlay
                    playsInline
                  />
                ) : (
                  <img className="wall-preview" src={prefs.wallpaper.url} alt="" />
                )}
                <span className="mono muted">{prefs.wallpaper.name}</span>
              </div>
            )}
          </div>
        </details>

        <details className="acc-item">
          <summary><span className="settings-section-icon"><i className="layui-icon layui-icon-username" /></span><span><b>Accounts</b><small>Sign-in methods and profiles</small></span><i className="layui-icon layui-icon-down settings-chevron" /></summary>
          <div className="acc-body">
            {accounts.length === 0 && <p className="muted">No accounts yet</p>}
            {accounts.map((acc) => (
              <div className="kv" key={acc.id}>
                <span>
                  {acc.username}
                  <span className={acc.type === 'microsoft' ? 'badge accent' : 'badge'}>
                    {acc.type === 'microsoft'
                      ? acc.online
                        ? 'Microsoft'
                        : 'Microsoft · signed out'
                      : acc.type === 'littleskin'
                        ? 'LittleSkin'
                        : 'Offline'}
                  </span>
                  {acc.selected ? ' · current' : ''}
                </span>
                <b>
                  <button
                    className="btn sm"
                    onClick={async () => {
                      await rpc('accounts.select', [acc.id]);
                      await reloadAccounts();
                    }}
                  >
                    Use
                  </button>
                  <button
                    className="btn sm"
                    style={{ marginLeft: 6 }}
                    onClick={async () => {
                      await rpc('accounts.remove', [acc.id]);
                      await reloadAccounts();
                    }}
                  >
                    Remove
                  </button>
                </b>
              </div>
            ))}

            <div className="row-actions">
              <input
                className="input"
                placeholder="Offline username (3-16)"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
              />
              <button
                className="btn primary sm"
                onClick={async () => {
                  try {
                    await rpc('accounts.add', [newName]);
                    setNewName('');
                    await reloadAccounts();
                  } catch (err) {
                    notify(`Add failed: ${(err as Error).message}`);
                  }
                }}
              >
                Add offline
              </button>
            </div>

            <div className="card-title" style={{ marginTop: 14 }}>Microsoft</div>
            <div className="row-actions">
              <input
                className="input"
                style={{ width: 300 }}
                placeholder="Azure client id"
                value={msId}
                onChange={(e) => setMsId(e.target.value)}
              />
              <input
                className="input"
                style={{ width: 260 }}
                placeholder="authority (common / tenant id)"
                value={msAuthority}
                onChange={(e) => setMsAuthority(e.target.value)}
              />
              <button
                className="btn sm"
                onClick={async () => {
                  await rpc('accounts.msClientId', [msId]);
                  await rpc('accounts.msAuthority', [msAuthority]);
                  notify('Microsoft settings saved');
                }}
              >
                Save
              </button>
            </div>
            <div className="row-actions">
              <button className="btn primary" onClick={startMicrosoft} disabled={msBusy}>
                {msBusy ? 'Waiting for approval…' : 'Sign in with Microsoft'}
              </button>
            </div>
            {msCode && <p className="muted">{msCode}</p>}

            <div className="card-title" style={{ marginTop: 14 }}>LittleSkin</div>
            <div className="row-actions">
              <input
                className="input"
                style={{ width: 260 }}
                placeholder="LittleSkin email"
                value={lsEmail}
                onChange={(e) => setLsEmail(e.target.value)}
              />
              <input
                className="input"
                style={{ width: 220 }}
                type="password"
                placeholder="Password"
                value={lsPassword}
                onChange={(e) => setLsPassword(e.target.value)}
              />
              <button
                className="btn primary sm"
                disabled={lsBusy || !lsEmail.trim() || !lsPassword}
                onClick={startLittleSkin}
              >
                {lsBusy ? 'Signing in…' : 'Sign in'}
              </button>
            </div>
            <p className="muted">
              littleskin.cn skins and its online servers. The launcher stores only the access
              token, never your password.
            </p>
            {lsMsg && <p className="muted">{lsMsg}</p>}
          </div>
        </details>

        <details className="acc-item">
          <summary><span className="settings-section-icon"><i className="layui-icon layui-icon-console" /></span><span><b>Java runtime</b><small>Runtime detection and versions</small></span><i className="layui-icon layui-icon-down settings-chevron" /></summary>
          <div className="acc-body">
            <div className="row-actions" style={{ marginTop: 0 }}>
              <button className="btn sm" onClick={detect}>
                Auto detect
              </button>
              {[8, 17, 21].map((major) => (
                <button
                  key={major}
                  className="btn sm"
                  disabled={javaBusy === major}
                  onClick={() => installJava(major)}
                >
                  {javaBusy === major ? '…' : `Install Java ${major}`}
                </button>
              ))}
            </div>
            {javaMsg && <p className="muted">{javaMsg}</p>}
            {runtimes.length === 0 ? (
              <p className="muted">No scan yet. Click Auto detect.</p>
            ) : (
              runtimes.map((rt) => (
                <div className="kv" key={rt.path}>
                  <span>Java {rt.major}</span>
                  <b className="mono">{rt.path}</b>
                </div>
              ))
            )}
          </div>
        </details>

        <details className="acc-item">
          <summary><span className="settings-section-icon"><i className="layui-icon layui-icon-folder" /></span><span><b>Game folder</b><small>Storage locations and files</small></span><i className="layui-icon layui-icon-down settings-chevron" /></summary>
          <div className="acc-body">
            <div className="kv">
              <span>Current</span>
              <b className="mono">{mcDir || '—'}</b>
            </div>
            <div className="row-actions" style={{ marginTop: 0 }}>
              <button
                className="btn sm"
                onClick={async () => {
                  const picked = await rpc<{ path: string }>('app.pickDirectory', [
                    'Select .minecraft folder',
                  ]);
                  if (!picked.path) return;
                  const applied = await rpc<{ path: string }>('minecraft.setDir', [picked.path]);
                  setMcDir(applied.path);
                }}
              >
                Choose .minecraft
              </button>
              <button
                className="btn sm"
                onClick={async () => {
                  const applied = await rpc<{ path: string }>('minecraft.setDir', ['']);
                  setMcDir(applied.path);
                }}
              >
                Use default
              </button>
            </div>
          </div>
        </details>

        <details className="acc-item">
          <summary><span className="settings-section-icon"><i className="layui-icon layui-icon-align-left" /></span><span><b>Logs</b><small>Diagnostics and log files</small></span><i className="layui-icon layui-icon-down settings-chevron" /></summary>
          <div className="acc-body">
            <p className="muted">
              Written daily to VeinLauncher/log, split into launcher / plugin / mlc / download.
            </p>
            <div className="row-actions" style={{ marginTop: 0 }}>
              <button className="btn sm" onClick={() => rpc('logs.openDir').catch(() => {})}>
                Open log folder
              </button>
            </div>
          </div>
        </details>

        <details className="acc-item">
          <summary><span className="settings-section-icon"><i className="layui-icon layui-icon-about" /></span><span><b>About</b><small>Version and project information</small></span><i className="layui-icon layui-icon-down settings-chevron" /></summary>
          <div className="acc-body">
            <div className="kv"><span>Version</span><b>{info?.version ?? '—'}</b></div>
            <div className="kv"><span>Data folder</span><b className="mono">{info?.dataDir ?? '—'}</b></div>
            <div className="kv"><span>Stack</span><b>Python + PySide6 WebView + React + TS</b></div>

            <div className="row-actions" style={{ marginTop: 10 }}>
              <button className="btn sm" onClick={checkUpdates} disabled={updateBusy === 'check'}>
                <i className="layui-icon layui-icon-refresh" />{' '}
                {updateBusy === 'check' ? 'Checking…' : 'Check for updates'}
              </button>
              {update?.html_url && (
                <button
                  className="btn sm ghost"
                  onClick={() => rpc('app.openUrl', [update.html_url])}
                >
                  Release page
                </button>
              )}
            </div>

            {update?.available && (
              <div className="update-card">
                <b>Update available: v{update.version}</b>
                {update.notes && <pre className="update-notes">{update.notes.slice(0, 1400)}</pre>}
                {updateBusy === 'download' && <LayuiProgress percent={updatePct} />}
                <div className="row-actions">
                  <button
                    className="btn primary sm"
                    onClick={downloadUpdate}
                    disabled={updateBusy !== ''}
                  >
                    {updateBusy === 'download' ? `Downloading ${updatePct}%` : 'Download update'}
                  </button>
                  {downloaded && (
                    <button className="btn sm" onClick={installUpdate} disabled={updateBusy !== ''}>
                      {updateBusy === 'install' ? 'Starting…' : 'Install update'}
                    </button>
                  )}
                </div>
              </div>
            )}

            {update && !update.available && !update.error && (
              <p className="muted">You are on the latest version.</p>
            )}
            {update?.error && <p className="muted">{update.error}</p>}
            {updateMsg && <p className="muted">{updateMsg}</p>}
          </div>
        </details>
      </div>
    </div>
  );
}
