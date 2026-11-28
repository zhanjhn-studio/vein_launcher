"""Vein Launcher 入口：QWebEngineView + React 前端 + QWebChannel 桥"""

from __future__ import annotations

import asyncio
import ctypes
import faulthandler
import json
import logging
import os
import sys
import time
from pathlib import Path

def _enable_dpi_awareness() -> None:
    """必须在导入 PySide6 / 创建任何窗口之前调用。

    否则进程会被 Windows 当作 DPI 不感知：150% 缩放下由 DWM 位图放大（界面变大 1.5 倍、
    右侧被裁），且该窗口出现时要切换桌面缩放上下文，桌面所有窗口会闪一下。
    """
    if sys.platform != "win32":
        return
    try:  # PER_MONITOR_AWARE_V2 = -4（Win10 1703+）
        if ctypes.windll.user32.SetProcessDpiAwarenessContext(ctypes.c_void_p(-4)):
            return
    except (AttributeError, OSError):
        pass
    try:  # 8.1+
        ctypes.windll.shcore.SetProcessDpiAwareness(2)
        return
    except (AttributeError, OSError):
        pass
    try:  # Vista+
        ctypes.windll.user32.SetProcessDPIAware()
    except (AttributeError, OSError):
        pass


_enable_dpi_awareness()

from PySide6.QtCore import QPoint, Qt, QTimer, QUrl
from PySide6.QtGui import QColor, QIcon
from PySide6.QtWebChannel import QWebChannel
from PySide6.QtWebEngineCore import QWebEnginePage, QWebEngineSettings
from PySide6.QtWebEngineWidgets import QWebEngineView
from PySide6.QtWidgets import (
    QApplication,
    QHBoxLayout,
    QLabel,
    QMainWindow,
    QMessageBox,
    QSizeGrip,
    QToolButton,
    QVBoxLayout,
    QWidget,
)

from vein_launcher.common.logging.logger import (
    install_excepthook,
    install_qt_message_handler,
    log_dir,
    setup_logger,
)
from vein_launcher.presentation.bridge import ApiBridge
from vein_launcher.presentation.context import AppContext, VERSION
from vein_launcher.presentation.hotkeys import GlobalHotkeys
from vein_launcher.presentation.palette import CommandPalette

logger = logging.getLogger("vein_launcher.presentation.main")

def _resources_dir() -> Path:
    """打包后资源在 _MEIPASS，开发态在仓库根目录"""
    if getattr(sys, "frozen", False):
        return Path(getattr(sys, "_MEIPASS", Path(sys.executable).parent))
    return Path(__file__).resolve().parents[2]


def _ensure_bundled_agent() -> None:
    """打包版：把 resources/agent/*.jar 复制到 <数据目录>/agent/（首次或缺失时）"""
    try:
        bundled = _resources_dir() / "agent"
        if not bundled.is_dir():
            return
        from vein_launcher.common.utils.path_utils import get_root_dir

        target = get_root_dir() / "agent"
        target.mkdir(parents=True, exist_ok=True)
        for jar in bundled.glob("vein-agent-*.jar"):
            dest = target / jar.name
            if not dest.is_file() or dest.stat().st_size != jar.stat().st_size:
                dest.write_bytes(jar.read_bytes())
    except Exception:
        logger.debug("复制随包 agent 失败", exc_info=True)


def _webui_dir() -> Path:
    if getattr(sys, "frozen", False):
        return Path(getattr(sys, "_MEIPASS", Path(sys.executable).parent)) / "webui" / "dist"
    return Path(__file__).parent / "webui" / "dist"


WEBUI_DIR = _webui_dir()

JS_LEVELS = {
    QWebEnginePage.JavaScriptConsoleMessageLevel.InfoMessageLevel: logging.INFO,
    QWebEnginePage.JavaScriptConsoleMessageLevel.WarningMessageLevel: logging.WARNING,
    QWebEnginePage.JavaScriptConsoleMessageLevel.ErrorMessageLevel: logging.ERROR,
}


class LoggingPage(QWebEnginePage):
    """把前端 console 与加载事件接进日志系统"""

    def javaScriptConsoleMessage(self, level, message, line_number, source_id):  # noqa: N802
        logger.log(
            JS_LEVELS.get(level, logging.INFO),
            "js %s:%s | %s",
            Path(source_id).name or source_id,
            line_number,
            message,
        )

    def javaScriptAlert(self, security_origin, msg):  # noqa: N802
        logger.info("js alert: %s", msg)

    def certificateError(self, error):  # noqa: N802
        logger.warning("证书错误：%s", error.description())
        return False


class TitleBar(QWidget):
    """自绘标题栏：拖动、最小化、最大化、关闭（替代系统原生边框）"""

    def __init__(self, window):
        super().__init__(window)
        self._window = window
        self._drag_offset = None
        self.setFixedHeight(40)
        self.setObjectName("vlTitleBar")
        self.setStyleSheet(
            """
            #vlTitleBar { background: #1b1f27; border-bottom: 1px solid #2b313d; }
            #vlTitleBar QLabel { color: #a4aec0; font-size: 12px; background: transparent; }
            #vlWinBtn {
                color: #a4aec0; background: transparent; border: 0;
                min-width: 42px; min-height: 28px; font-size: 13px; border-radius: 6px;
            }
            #vlWinBtn:hover { background: #2d3441; color: #e6e9f0; }
            #vlCloseBtn:hover { background: #c0504d; color: #ffffff; }
            """
        )

        layout = QHBoxLayout(self)
        layout.setContentsMargins(12, 0, 6, 0)
        layout.setSpacing(4)

        logo = QLabel(self)
        icon_path = _resources_dir() / "assets" / "logo.png"
        if icon_path.is_file():
            logo.setPixmap(QIcon(str(icon_path)).pixmap(20, 20))
        title = QLabel(f"Vein Launcher {VERSION}", self)
        title.setStyleSheet("color:#e6e9f0; font-size:12.5px; font-weight:600;")
        layout.addWidget(logo)
        layout.addSpacing(8)
        layout.addWidget(title)
        layout.addStretch(1)

        for text, name, slot, tip in (
            ("─", "vlWinBtn", self._window.showMinimized, "最小化"),
            ("❐", "vlWinBtn", self._toggle_max, "最大化"),
            ("✕", "vlCloseBtn", self._window.close, "关闭"),
        ):
            button = QToolButton(self)
            button.setText(text)
            button.setObjectName(name)
            button.setToolTip(tip)
            button.clicked.connect(slot)
            layout.addWidget(button)

    def _toggle_max(self) -> None:
        if self._window.isMaximized():
            self._window.showNormal()
        else:
            self._window.showMaximized()

    def mousePressEvent(self, event) -> None:  # noqa: N802
        if event.button() == Qt.MouseButton.LeftButton and not self._window.isMaximized():
            self._drag_offset = event.globalPosition().toPoint() - self._window.pos()
        super().mousePressEvent(event)

    def mouseMoveEvent(self, event) -> None:  # noqa: N802
        if self._drag_offset is not None and event.buttons() & Qt.MouseButton.LeftButton:
            self._window.move(event.globalPosition().toPoint() - self._drag_offset)
        super().mouseMoveEvent(event)

    def mouseReleaseEvent(self, event) -> None:  # noqa: N802
        self._drag_offset = None
        super().mouseReleaseEvent(event)

    def mouseDoubleClickEvent(self, event) -> None:  # noqa: N802
        self._toggle_max()
        super().mouseDoubleClickEvent(event)


class MainWindow(QMainWindow):
    """主窗口：原生边框 + WebView"""

    def __init__(self, context: AppContext):
        super().__init__()
        started = time.perf_counter()
        self._ctx = context

        self.setWindowTitle(f"Vein Launcher {VERSION}")
        import queue as _queue

        self._hotkey_results: "_queue.Queue" = _queue.Queue()
        self._palette_results: "_queue.Queue" = _queue.Queue()
        self._hotkey_timer = QTimer(self)
        self._hotkey_timer.timeout.connect(self._drain_hotkey_results)
        self._hotkey_timer.start(120)
        self.resize(1280, 820)
        self.setMinimumSize(1080, 680)

        self.setWindowFlag(Qt.WindowType.FramelessWindowHint, True)
        self.view = QWebEngineView(self)
        page = LoggingPage(self.view)
        # 提前给页面铺底色，避免首帧白屏闪烁
        page.setBackgroundColor(QColor("#101318"))
        # 页面以 file:// 加载，必须显式允许加载远程图片/资源（Modrinth 图标、LittleSkin 预览）
        page_settings = page.settings()
        page_settings.setAttribute(
            QWebEngineSettings.WebAttribute.LocalContentCanAccessRemoteUrls, True
        )
        page_settings.setAttribute(
            QWebEngineSettings.WebAttribute.LocalContentCanAccessFileUrls, True
        )
        self.view.setPage(page)

        container = QWidget(self)
        container.setObjectName("vlRoot")
        container.setStyleSheet("#vlRoot { background: #15181e; }")
        layout = QVBoxLayout(container)
        layout.setContentsMargins(0, 0, 0, 0)
        layout.setSpacing(0)
        self.titlebar = TitleBar(self)
        layout.addWidget(self.titlebar)
        layout.addWidget(self.view, 1)
        self.setCentralWidget(container)

        self._grip = QSizeGrip(container)
        self._grip.setFixedSize(16, 16)

        # 全局热键（Ctrl+Alt+0..9）：工具页把指令绑上来，游戏在前台时也能复制
        self.hotkeys = GlobalHotkeys(lambda: int(self.winId()), self._on_hotkey_fired)
        self.hotkeys.install()

        # 指令速查小窗（Ctrl+Alt+Q）：游戏内唤起，搜索后回车复制
        self.palette = CommandPalette()
        self.palette.set_source(lambda: (self.bridge.palette_entries, self.bridge.palette_nodes))
        self.palette.picked.connect(self._on_palette_picked)
        self.palette.send_requested.connect(self._on_palette_send)
        self.hotkeys.set_palette_callback(self.palette.open_palette)
        self.hotkeys.set_chat_callback(self.open_ai_chat)
        self.hotkeys.enable_palette()

        self.channel = QWebChannel(page)
        self.bridge = ApiBridge(context, page, self)
        self.bridge._pick_request.connect(self._on_pick_directory)
        self.bridge._clip_request.connect(self._on_clipboard_request)
        self.bridge._hotkey_request.connect(self._on_hotkey_request)
        self.channel.registerObject("bridge", self.bridge)
        page.setWebChannel(self.channel)

        self.view.loadStarted.connect(lambda: logger.info("页面开始加载"))
        self.view.loadProgress.connect(
            lambda p: logger.debug("加载进度 %s%%", p) if p % 25 == 0 else None
        )
        self.view.loadFinished.connect(self._on_load_finished)
        page.renderProcessTerminated.connect(self._on_renderer_crashed)

        # 主线程心跳：卡顿超过 3 秒立刻写入日志，便于定位「未响应」
        self._last_beat = time.monotonic()
        self._heartbeat = QTimer(self)
        self._heartbeat.setInterval(1000)
        self._heartbeat.timeout.connect(self._beat)
        self._heartbeat.start()

        index = WEBUI_DIR / "index.html"
        if not index.is_file():
            logger.error("前端未构建：%s", index)
        logger.info("加载前端：%s", index)
        self.view.load(QUrl.fromLocalFile(str(index)))
        self.bridge.start()
        logger.info("主窗口初始化完成，耗时 %.0f ms", (time.perf_counter() - started) * 1000)

    # ------------------------------------------------------------------
    def _beat(self) -> None:
        now = time.monotonic()
        gap = now - self._last_beat
        if gap > 3.0:
            logger.warning("主线程卡顿 %.1f 秒（可能是同步阻塞或跨线程调用 Qt）", gap)
        self._last_beat = now

    def _on_load_finished(self, ok: bool) -> None:
        if ok:
            logger.info("页面加载完成")
        else:
            logger.error("页面加载失败")

    def _on_pick_directory(self, holder: dict) -> None:
        """在 UI 线程弹出目录选择框（供 bridge 的 app.pickDirectory 使用）"""
        from PySide6.QtWidgets import QFileDialog

        start = str(Path.home())
        current = holder.get("default") or start
        if holder.get("mode") == "file":
            chosen, _ = QFileDialog.getOpenFileName(
                self, holder.get("title", "Select file"), current, holder.get("filters", "")
            )
        else:
            chosen = QFileDialog.getExistingDirectory(
                self, holder.get("title", "Select folder"), current
            )
        holder["result"] = chosen or ""
        holder["event"].set()

    # ------------------------------------------------------------------
    # 工具页：剪贴板 / 全局热键（都在 UI 线程执行）
    # ------------------------------------------------------------------
    def _on_clipboard_request(self, text: str, holder: dict) -> None:
        """把文本写进系统剪贴板（由 bridge 的 tools.copy 触发）"""
        from PySide6.QtGui import QGuiApplication

        try:
            clipboard = QGuiApplication.clipboard()
            clipboard.setText(str(text))
            holder["ok"] = clipboard.text() == str(text)
            if not holder["ok"]:
                logger.warning("剪贴板回读不一致：%r", text[:60])
        except Exception:
            logger.exception("写入剪贴板失败")
            holder["ok"] = False
        finally:
            holder["event"].set()

    def _on_hotkey_request(self, holder: dict) -> None:
        """注册 Ctrl+Alt+0..9 与小窗热键（由 bridge 的 tools.bindHotkeys 触发）"""
        try:
            key = holder.get("palette_key")
            if key:
                holder["palette_key"] = self.hotkeys.set_palette_key(str(key))
            holder["result"] = self.hotkeys.bind(holder.get("entries") or [])
            holder["result"]["paletteKey"] = self.hotkeys._palette_key
        except Exception as exc:
            logger.exception("注册全局热键失败")
            holder["result"] = {"ok": False, "error": str(exc), "bound": [], "failed": []}
        finally:
            holder["event"].set()

    def open_ai_chat(self) -> None:
        import time as _time
        now = _time.monotonic()
        if now - getattr(self, "_last_ai_hotkey", 0.0) < 1.0:
            return
        self._last_ai_hotkey = now
        try:
            from PySide6.QtCore import Qt as _Qt

            # 保留最大化状态，只去掉最小化
            state = self.windowState()
            self.setWindowState((state & ~_Qt.WindowState.WindowMinimized) | _Qt.WindowState.WindowActive)
            if not self.isVisible():
                self.show()
            self.raise_()
            self.activateWindow()
            # Windows 前台锁下第一次可能失败，稍后再试一次
            QTimer.singleShot(180, lambda: (self.raise_(), self.activateWindow()))
            self.bridge._run_js("window.__veinNavigate && window.__veinNavigate('ai')")
            self.bridge._run_js(
                "setTimeout(function(){var t=document.querySelector('.ai-composer textarea');"
                "if(t){t.focus();}},350)"
            )
        except Exception:
            logger.exception("打开 AI 对话失败")

    def _on_hotkey_fired(self, slot: int, text: str, title: str) -> None:
        """热键按下：优先通过 MLC agent 直接发给游戏，失败再复制到剪贴板"""
        import asyncio
        import threading

        def worker() -> None:
            mode = "copy"
            try:
                command = (text or "").strip()
                if command:
                    payload = command if command.startswith("/") else "/" + command
                    asyncio.run(self._ctx.mlc.agent_chat(payload))
                    mode = "sent"
            except Exception as exc:  # agent 不在线 / 游戏未启动 / 总开关关闭
                message = str(exc)
                logger.info("热键 MLC 发送失败，改用剪贴板：%s", message)
                if "总开关" in message or "turned off" in message:
                    mode = "copy-mlc-off"
            self._hotkey_results.put((slot, text, title, mode))

        threading.Thread(target=worker, name="vein-hotkey", daemon=True).start()

    def _bind_saved_hotkeys(self) -> None:
        """启动时把 config/tools.json 里带槽位的自定义指令绑成全局热键"""
        try:
            from vein_launcher.common.utils.path_utils import get_config_dir

            config_path = get_config_dir() / "tools.json"
            if not config_path.is_file():
                return
            data = json.loads(config_path.read_text(encoding="utf-8-sig"))
            entries = [
                {"slot": item.get("slot"), "text": item.get("cmd"), "title": item.get("title")}
                for item in data.get("favorites", [])
                if item.get("slot") is not None and item.get("cmd")
            ]
            palette_key = str(data.get("paletteKey") or "Q").upper()
            if palette_key != "Q":
                self.hotkeys.set_palette_key(palette_key)
            if not entries:
                return
            result = self.hotkeys.bind(entries)
            logger.info("启动时绑定自定义指令热键：%s", result.get("bound"))
        except Exception:
            logger.exception("启动时绑定指令热键失败")

    def _drain_hotkey_results(self) -> None:
        """主线程轮询：把工作线程的热键结果取回来处理"""
        while True:
            try:
                slot, text, title, mode = self._hotkey_results.get_nowait()
            except Exception:
                return
            self._hotkey_done(slot, text, title, mode)
        while True:
            try:
                command, ok, error = self._palette_results.get_nowait()
            except Exception:
                return
            self._on_palette_send_done(command, ok, error)

    def _hotkey_done(self, slot: int, text: str, title: str, mode: str) -> None:
        from PySide6.QtGui import QGuiApplication

        if mode == "sent":
            logger.info("全局热键 Ctrl+Alt+%s → 已发送到游戏：%s", slot, title or text)
        else:
            try:
                QGuiApplication.clipboard().setText(text)
            except Exception:
                logger.exception("热键复制失败")
                return
            logger.info("全局热键 Ctrl+Alt+%s → 已复制：%s", slot, title or text)
        self.bridge.push_hotkey(slot, text, title, mode)

    def _on_palette_send(self, command: str) -> None:
        """速查窗按 Enter：通过 MLC agent 直接发进游戏"""
        import asyncio
        import threading

        def worker() -> None:
            ok = False
            error = ""
            try:
                asyncio.run(self._ctx.mlc.agent_chat(command))
                ok = True
            except Exception as exc:  # 游戏没开 / agent 未连接
                error = str(exc)
            self._palette_results.put((command, ok, error))

        threading.Thread(target=worker, name="vein-palette-send", daemon=True).start()

    def _on_palette_send_done(self, command: str, ok: bool, error: str) -> None:
        from PySide6.QtGui import QGuiApplication

        if ok:
            logger.info("速查窗已发送到游戏：%s", command)
            return
        try:
            QGuiApplication.clipboard().setText(command)
        except Exception:
            logger.exception("速查窗复制失败")
        logger.info("速查窗发送失败（%s），已复制到剪贴板：%s", error, command)

        box = QMessageBox(self)
        box.setIcon(QMessageBox.Icon.Warning)
        box.setWindowTitle("发送失败")
        box.setText("游戏没有在运行、MLC agent 未连接，或 MLC 总开关未开启。")
        box.setInformativeText(f"指令已自动复制到剪贴板：\n{command}")
        box.setStandardButtons(QMessageBox.StandardButton.Ok)
        box.setAttribute(Qt.WidgetAttribute.WA_DeleteOnClose, False)
        box.open()
        QTimer.singleShot(8000, box.close)

    def _on_palette_picked(self, command: str) -> None:
        """速查窗里选中并复制了一条指令"""
        logger.info("速查窗选中：%s", command)

    def resizeEvent(self, event) -> None:  # noqa: N802
        super().resizeEvent(event)
        if hasattr(self, "_grip"):
            self._grip.move(self.width() - 18, self.height() - 18)
            self._grip.raise_()

    def _on_renderer_crashed(self, status, exit_code: int) -> None:
        logger.critical("渲染进程终止：status=%s exit_code=%s", status, exit_code)

    def _kill_game_process(self) -> None:
        """process.kill() 是协程，必须在事件循环里 await，否则关窗不会结束游戏。"""
        try:
            proc = getattr(self._ctx.launcher, "process", None)
            if proc is None:
                return
            runner = getattr(self.bridge, "_runner", None)
            loop = getattr(runner, "loop", None)
            if loop is not None and loop.is_running():
                asyncio.run_coroutine_threadsafe(proc.kill(), loop)
            else:
                new_loop = asyncio.new_event_loop()
                try:
                    new_loop.run_until_complete(proc.kill())
                finally:
                    new_loop.close()
        except Exception:
            logger.debug("结束游戏进程失败", exc_info=True)

    def closeEvent(self, event) -> None:  # noqa: N802 - Qt 约定
        logger.info("窗口关闭，开始释放资源")
        try:
            self.hotkeys.uninstall()
        except Exception:
            logger.debug("注销全局热键失败", exc_info=True)
        try:
            self.bridge.shutdown(self._ctx)
            self._kill_game_process()
        except Exception:
            logger.exception("关闭清理失败")
        finally:
            super().closeEvent(event)


def _enable_crash_handler(logger_root: logging.Logger):
    """faulthandler 写到独立文件：Chromium 的首次机会 COM 异常(0x8001010d)不再刷屏控制台"""
    try:
        crash_file = log_dir() / "crash.log"
        handle = open(crash_file, "a", encoding="utf-8", buffering=1)
        faulthandler.enable(file=handle, all_threads=True)
        logger_root.debug("faulthandler 输出：%s", crash_file)
        return handle
    except OSError:
        logger_root.exception("crash.log 打开失败，回退到默认 faulthandler")
        faulthandler.enable()
        return None


def _hide_console() -> None:
    """隐藏启动器自身的控制台窗口（打包后配合 --noconsole 更彻底）"""
    if sys.platform != "win32":
        return
    if os.environ.get("VEIN_SHOW_CONSOLE") == "1":
        return
    try:
        import ctypes

        kernel32 = ctypes.windll.kernel32
        user32 = ctypes.windll.user32
        hwnd = kernel32.GetConsoleWindow()
        if hwnd:
            user32.ShowWindow(hwnd, 0)  # SW_HIDE
    except Exception:
        pass


def _schedule_auto_exit(app: QApplication) -> None:
    """测试模式自毁：VEIN_AUTO_EXIT=10 → 10 秒后自动退出（默认不开）"""
    raw = os.environ.get("VEIN_AUTO_EXIT")
    if not raw:
        return
    try:
        seconds = float(raw)
    except ValueError:
        return
    if seconds <= 0:
        return
    logger.info("测试模式：%.0f 秒后自动退出", seconds)
    QTimer.singleShot(int(seconds * 1000), app.quit)


def main() -> int:
    _hide_console()
    _ensure_bundled_agent()
    logger_root = setup_logger()
    _crash_handle = _enable_crash_handler(logger_root)
    install_excepthook(logger_root)
    install_qt_message_handler(logger_root)

    logger.info("Vein Launcher 启动 version=%s pid=%s", VERSION, __import__("os").getpid())
    logger.info("日志目录：%s", log_dir())
    logger.info(
        "环境：python=%s qt=%s platform=%s",
        sys.version.split()[0],
        __import__("PySide6.QtCore", fromlist=["qVersion"]).qVersion(),
        sys.platform,
    )

    app = QApplication(sys.argv)
    app.setApplicationName("Vein Launcher")
    app.setOrganizationName("Vein Studio")
    # 让任务栏使用我们自己的图标，而不是 pythonw.exe 的默认图标
    try:
        import ctypes

        ctypes.windll.shell32.SetCurrentProcessExplicitAppUserModelID("VeinStudio.VeinLauncher")
    except Exception:
        pass
    icon = _resources_dir() / "assets" / "logo.ico"
    if not icon.is_file():
        icon = Path(__file__).resolve().parents[2] / "assets" / "logo.png"
    if icon.is_file():
        app.setWindowIcon(QIcon(str(icon)))

    started = time.perf_counter()
    context = AppContext()
    logger.info("服务装配完成，耗时 %.0f ms", (time.perf_counter() - started) * 1000)

    window = MainWindow(context)
    if icon.is_file():
        window.setWindowIcon(QIcon(str(icon)))
    window.show()
    QTimer.singleShot(1500, window._bind_saved_hotkeys)
    # 热键已在 MainWindow 构造期注册（winId 提前有效），这里不再重复注册以免 1409
    logger.info("窗口已显示")
    _schedule_auto_exit(app)

    code = app.exec()
    logger.info("退出，code=%s", code)

    if os.environ.get("VEIN_RESET_ON_EXIT") == "1":
        import shutil
        import time as _time

        from vein_launcher.common.utils.path_utils import get_root_dir

        root = get_root_dir()
        logger.info("测试清理：删除数据根目录 %s", root)

        # Windows 下必须先把日志/崩溃文件句柄关掉，否则目录删不干净
        faulthandler.disable()
        if _crash_handle is not None:
            try:
                _crash_handle.close()
            except OSError:
                pass
        for handler in list(logger_root.handlers):
            try:
                handler.close()
            except OSError:
                pass
            logger_root.removeHandler(handler)

        for attempt in range(3):
            shutil.rmtree(root, ignore_errors=True)
            if not root.exists():
                break
            _time.sleep(0.4)
        if root.exists():
            print(f"failed to remove {root}")  # 只在本机调试；正常无控制台
    return code


if __name__ == "__main__":
    raise SystemExit(main())
