import React, { useEffect, useMemo, useState } from 'react';
import { rpc } from './bridge';
import { Empty, LayuiCheckbox, LayuiProgress, RemoteIcon } from './ui';
import type { AccountInfo } from './types';

interface SkinState {
  has: boolean;
  model?: string;
  source?: string;
  data_url?: string;
  size?: [number, number];
  updated_at?: number;
}

interface SkinRow extends AccountInfo {
  skin: SkinState;
}

interface LibraryItem {
  tid: number;
  name: string;
  type: string;
  hd: boolean;
  likes: number;
  author: string;
  preview: string;
}

export function SkinsPage({ notify }: { notify: (text: string) => void }) {
  const [rows, setRows] = useState<SkinRow[]>([]);
  const [activeId, setActiveId] = useState('');
  const [model, setModel] = useState<'classic' | 'slim'>('classic');
  const [reloadKey, setReloadKey] = useState(0);
  const [busy, setBusy] = useState('');
  const [progress, setProgress] = useState(0);
  const [message, setMessage] = useState('');
  const [remote, setRemote] = useState<{ url: string; data_url: string; model: string } | null>(null);
  const [libItems, setLibItems] = useState<LibraryItem[]>([]);
  const [libPage, setLibPage] = useState(1);
  const [libQuery, setLibQuery] = useState('');
  const [libBusy, setLibBusy] = useState('');
  const [libError, setLibError] = useState('');

  const load = () =>
    rpc<SkinRow[]>('skins.list')
      .then((list) => {
        setRows(list);
        setActiveId((prev) => (prev && list.some((r) => r.id === prev) ? prev : list[0]?.id ?? ''));
      })
      .catch(() => setRows([]));

  useEffect(() => {
    load();
  }, [reloadKey]);

  const active = useMemo(() => rows.find((r) => r.id === activeId) ?? null, [rows, activeId]);

  useEffect(() => {
    if (!active) return;
    setModel(active.skin.model === 'slim' ? 'slim' : 'classic');
    setRemote(null);
    setMessage('');
  }, [activeId, active?.skin.model, active?.skin.has]);

  const preview = remote?.data_url || active?.skin.data_url || '';

  const loadLibrary = async (page = 1, keyword = libQuery) => {
    setLibBusy('load');
    setLibError('');
    try {
      const res = await rpc<{
        items: LibraryItem[];
        page: number;
        has_more: boolean;
        error?: string;
      }>('skins.library', [page, keyword]);
      if (res.error) setLibError(res.error);
      setLibItems((prev) => (page === 1 ? res.items : [...prev, ...res.items]));
      setLibPage(res.page || page);
    } catch (err) {
      setLibError((err as Error).message);
    } finally {
      setLibBusy('');
    }
  };

  useEffect(() => {
    loadLibrary(1, '');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const downloadFromLibrary = async (item: LibraryItem) => {
    if (!active) return;
    setBusy(`dl-${item.tid}`);
    setMessage('');
    try {
      const res = await rpc<{ ok: boolean; error?: string }>('skins.download', [
        active.id,
        item.tid,
        item.type,
      ]);
      if (!res.ok) {
        setMessage(res.error || 'Download failed');
        return;
      }
      setMessage(`Downloaded “${item.name}” to ${active.username}.`);
      setRemote(null);
      setReloadKey((k) => k + 1);
    } catch (err) {
      setMessage((err as Error).message);
    } finally {
      setBusy('');
    }
  };

  const importSkin = async () => {
    if (!active) return;
    setBusy('import');
    setProgress(15);
    setMessage('');
    try {
      const picked = await rpc<{ path: string }>('app.pickFile', [
        'Select a skin',
        'PNG image (*.png)',
      ]);
      setProgress(45);
      if (!picked.path) {
        setProgress(0);
        return;
      }
      await rpc('skins.import', [active.id, picked.path, model]);
      setProgress(100);
      setMessage('Skin saved locally.');
      setRemote(null);
      setReloadKey((k) => k + 1);
    } catch (err) {
      setMessage((err as Error).message);
      notify('Skin import failed');
    } finally {
      setBusy('');
      window.setTimeout(() => setProgress(0), 900);
    }
  };

  const clearSkin = async () => {
    if (!active) return;
    setBusy('clear');
    setMessage('');
    try {
      await rpc('skins.clear', [active.id]);
      setRemote(null);
      setMessage('Skin removed.');
      setReloadKey((k) => k + 1);
    } catch (err) {
      setMessage((err as Error).message);
    } finally {
      setBusy('');
    }
  };

  const fetchRemote = async () => {
    if (!active) return;
    setBusy('remote');
    setProgress(20);
    setMessage('');
    try {
      const result = await rpc<{ ok: boolean; error?: string; url?: string; data_url?: string; model?: string }>(
        'skins.remote',
        [active.id]
      );
      setProgress(90);
      if (!result.ok) {
        setMessage(result.error || 'No skin found on LittleSkin');
        return;
      }
      setRemote({
        url: result.url || '',
        data_url: result.data_url || '',
        model: result.model || 'classic',
      });
      setModel(result.model === 'slim' ? 'slim' : 'classic');
      setMessage('Loaded the skin currently set on LittleSkin.');
    } catch (err) {
      setMessage((err as Error).message);
    } finally {
      setBusy('');
      setProgress(100);
      window.setTimeout(() => setProgress(0), 700);
    }
  };

  return (
    <div className="page-shell">
      <div className="page-head">
        <h1>Skins</h1>
        <span className="muted">Import a PNG or read the skin from LittleSkin</span>
      </div>

      {rows.length === 0 ? (
        <Empty>
          No accounts yet. Add one in Settings → Accounts, then come back to pick a skin.
        </Empty>
      ) : (
        <div className="skin-layout">
          <aside className="skin-accounts">
            <div className="skin-account-heading"><b>选择角色</b><span>{rows.length} 个账号</span></div>
            {rows.map((row) => (
              <button
                key={row.id}
                className={`skin-account ${row.id === activeId ? 'active' : ''}`}
                onClick={() => setActiveId(row.id)}
              >
                <span className={`badge ${row.type === 'microsoft' ? 'accent' : ''}`}>
                  {row.type === 'microsoft' ? 'MS' : row.type === 'littleskin' ? 'LS' : 'OFF'}
                </span>
                <b>{row.username}</b>
                <em>{row.skin.has ? 'skin set' : 'no skin'}</em>
              </button>
            ))}
          </aside>

          <section className="skin-main">
            <div className="skin-workspace-heading"><div><span>外观工作台</span><b>{active?.username || '选择一个账号'}</b></div><span className="skin-format">PNG · 64 × 64</span></div>
            <div className="skin-preview">
              {preview ? (
                <>
                  <div className="skin-head">
                    <div className="skin-head-layer base" style={headStyle(preview, 8)} />
                    <div className="skin-head-layer hat" style={headStyle(preview, 40)} />
                  </div>
                  <img className="skin-texture" src={preview} alt="skin texture" />
                  <div className="skin-meta">
                    <b>{active?.username}</b>
                    <span>
                      {remote
                        ? 'LittleSkin skin (read only)'
                        : active?.skin.has
                          ? `Local · ${active.skin.size ? `${active.skin.size[0]}×${active.skin.size[1]}` : 'PNG'} · ${
                              active.skin.model === 'slim' ? 'Slim' : 'Classic'
                            }`
                          : 'Default skin'}
                    </span>
                  </div>
                </>
              ) : (
                <div className="skin-empty">
                  <i className="layui-icon layui-icon-picture" />
                  <span>No skin preview yet</span>
                </div>
              )}
            </div>

            <div className="skin-controls">
              <div className="skin-row">
                <span>Slim arms</span>
                <LayuiCheckbox
                  checked={model === 'slim'}
                  onChange={(next) => setModel(next ? 'slim' : 'classic')}
                  label={model === 'slim' ? 'Slim (3px arms)' : 'Classic (4px arms)'}
                />
              </div>

              {progress > 0 && <LayuiProgress percent={progress} />}

              <div className="row-actions">
                <button className="btn primary" disabled={Boolean(busy)} onClick={importSkin}>
                  <i className="layui-icon layui-icon-upload-drag" /> Import PNG
                </button>
                {active?.type === 'littleskin' && (
                  <button className="btn" disabled={Boolean(busy)} onClick={fetchRemote}>
                    <i className="layui-icon layui-icon-refresh" /> Load from LittleSkin
                  </button>
                )}
                {active?.skin.has && (
                  <button className="btn" disabled={Boolean(busy)} onClick={clearSkin}>
                    Remove
                  </button>
                )}
              </div>

              {message && <p className="muted">{message}</p>}

              <p className="muted skin-note">
                Offline and Microsoft accounts: the launcher stores the skin and shows the preview.
                Minecraft only renders custom skins through a skin mod (CustomSkinLoader) or a
                LittleSkin account launched with authlib-injector.
                {active?.type === 'littleskin' && (
                  <>
                    {' '}
                    To change the LittleSkin skin itself, use{' '}
                    <button
                      className="link-btn"
                      onClick={() => rpc('app.openUrl', ['https://littleskin.cn/user/closet'])}
                    >
                      littleskin.cn closet
                    </button>
                    .
                  </>
                )}
              </p>
            </div>
          </section>
        </div>
      )}

      <section className="skin-library">
        <div className="skin-library-head">
          <div>
            <b>LittleSkin library</b>
            <span className="muted">Download a public skin straight into the selected account</span>
          </div>
          <div className="row-actions">
            <input
              className="input"
              placeholder="Search skins…"
              value={libQuery}
              onChange={(e) => setLibQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') loadLibrary(1);
              }}
            />
            <button className="btn sm" onClick={() => loadLibrary(1)} disabled={libBusy === 'load'}>
              {libBusy === 'load' ? 'Searching…' : 'Search'}
            </button>
          </div>
        </div>

        {libError && <p className="muted">{libError}</p>}
        {libItems.length === 0 && !libError && (
          <Empty>No skins loaded yet — press Search.</Empty>
        )}

        {libItems.length > 0 && (
          <div className="library-grid">
            {libItems.map((item) => (
              <div className="library-card" key={item.tid}>
                <RemoteIcon src={item.preview} alt={item.name} fallback="icons/writable_book.png" />
                <b title={item.name}>{item.name}</b>
                <span>
                  {item.type === 'slim' ? 'Slim' : 'Classic'}
                  {item.hd ? ' · HD' : ''} · ♥ {item.likes}
                  {item.author ? ` · ${item.author}` : ''}
                </span>
                <button
                  className="btn sm"
                  disabled={!active || busy !== ''}
                  onClick={() => downloadFromLibrary(item)}
                >
                  {busy === `dl-${item.tid}` ? 'Downloading…' : 'Download'}
                </button>
              </div>
            ))}
          </div>
        )}

        {libItems.length > 0 && (
          <button
            className="btn sm"
            style={{ marginTop: 12 }}
            disabled={libBusy !== ''}
            onClick={() => loadLibrary(libPage + 1)}
          >
            {libBusy === 'load' ? 'Loading…' : 'Load more'}
          </button>
        )}
      </section>
    </div>
  );
}

function headStyle(dataUrl: string, x: number): React.CSSProperties {
  // 64×64 皮肤里头部在 (8,8)，帽子层在 (40,8)；用 800% 放大把 8×8 铺满 96px 方块
  const offsetX = -(x * 100) / 8;
  return {
    backgroundImage: `url(${dataUrl})`,
    backgroundSize: '800% 800%',
    backgroundPosition: `${offsetX}% -100%`,
  };
}
