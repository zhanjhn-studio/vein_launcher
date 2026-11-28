"""Vein Launcher AI 助手：账号认证、流式输出、本地工具调用。"""

from __future__ import annotations

import asyncio
import json
import logging
import re
from typing import Any, Dict, List, Optional

import aiohttp

logger = logging.getLogger(__name__)

ACCOUNT_BASE = "https://account.zhanjhn.cn"
DEFAULT_MODEL = "qwen2.5vl:7b"

SYSTEM_PROMPT = """你是 Vein Launcher（Minecraft Java 启动器）内置的 AI 助手。
当前用户与启动器状态会在下方给出。回答使用 Markdown：标题、列表、代码块、表格都可以。"""

TOOL_PROMPT = """你是 Vein Launcher（Minecraft Java 启动器）专用的 AI 操作代理。
你可以直接调用启动器本地工具，全部自动执行，不需要用户确认。你自己判断操作是否安全；破坏性操作只在用户明确要求时执行。
工具调用对用户只显示一个工具图标和名称，不显示参数；不要向用户复述 JSON 或参数。
完全模式：直接执行，不要询问“是否允许”。需要调用工具时，只输出一行 JSON：
{"tool":"工具名","args":{...}}
工具返回后你会收到一条以「工具结果」开头的消息，再继续回答用户。
可用工具：
- versions.list：列出已安装版本，无参数
- versions.install：下载/安装版本，args: {"version_id":"1.20.1","loader":"","loader_version":""}
- mods.search：搜索 Modrinth 模组，args: {"query":"优化"}（结果会以卡片显示，不要重复列出）
- mods.install：安装模组，args: {"slug":"sodium"}
- mlc.status：查看 MLC 连接状态
- mlc.command：向游戏发送聊天命令，args: {"command":"/time set day"}
- game.status：查看正在运行的游戏
- app.info：查看启动器信息
- game.give：给玩家物品，args: {"item":"minecraft:diamond","count":64}
- shortcuts.set：修改 Ctrl+Alt+数字 快捷指令，args: {"slot":3,"title":"钻石","command":"/give @s diamond 64"}
- game.launch：一键启动游戏，args: {"version_id":"1.21.4"}（不填则用已安装的第一个）
不要编造工具执行结果。下载、安装、发命令前先确认用户意图；删除类操作只有管理员可以要求。"""


class AIAgent:
    def __init__(self, bridge):
        self.bridge = bridge

    # ------------------------------------------------------------------
    def _emit(self, payload: Dict[str, Any]) -> None:
        try:
            script = "window.__veinAi(" + json.dumps(payload, ensure_ascii=False) + ");"
            self.bridge._run_js(script)
        except Exception:
            logger.debug("AI event emit failed", exc_info=True)

    def _session(self) -> str:
        try:
            data = self.bridge._account_load()
            return str(data.get("session") or "")
        except Exception:
            return ""

    def _user(self) -> Dict[str, Any]:
        try:
            return (self.bridge._account_load().get("user") or {})
        except Exception:
            return {}

    def _is_admin(self) -> bool:
        group = self._user().get("group") or {}
        return group.get("key") == "admin" or bool(group.get("is_admin"))

    def _context_text(self) -> str:
        try:
            installed = self.bridge._ctx.versions.list_installed()
        except Exception:
            installed = []
        try:
            mlc = self.bridge._ctx.mlc.state()
        except Exception:
            mlc = {}
        user = self._user()
        lines = [
            f"当前用户：{user.get('username', '未登录')}（{'管理员' if self._is_admin() else '普通用户'}）",
            f"已安装版本：{json.dumps(installed, ensure_ascii=False)[:3000]}",
            f"MLC 状态：{json.dumps(mlc, ensure_ascii=False)[:1000]}",
        ]
        return "\n".join(lines)

    # ------------------------------------------------------------------
    async def run(self, history: List[Dict[str, Any]], model: str = "", mode: str = "full") -> None:
        logger.info("AI run start model=%s", model)
        session = self._session()
        if not session:
            self._emit({"type": "error", "message": "请先在「我的」登录 ZHANJHN 统一账号"})
            return
        if not history:
            self._emit({"type": "error", "message": "消息为空"})
            return
        model = (model or DEFAULT_MODEL).strip() or DEFAULT_MODEL
        messages: List[Dict[str, Any]] = [
            {"role": "system", "content": SYSTEM_PROMPT + "\n\n" + TOOL_PROMPT + "\n\n" + self._context_text()}
        ]
        for item in history[-20:]:
            role = str(item.get("role") or "user")
            content = str(item.get("content") or "")
            if role in ("user", "assistant") and content:
                messages.append({"role": role, "content": content})

        rounds = 0
        while rounds < 3:
            rounds += 1
            self._emit({"type": "start", "round": rounds, "reset": rounds > 1})
            logger.info("AI stream round=%s messages=%s", rounds, len(messages))
            try:
                content, reasoning, usage = await self._stream_once(session, model, messages)
            except Exception as exc:
                self._emit({"type": "error", "message": str(exc)})
                return
            self._emit({"type": "round_done", "usage": usage})
            if not content.strip():
                self._emit({"type": "done", "usage": usage})
                return
            tool = self._parse_tool(content)
            if not tool:
                self._emit({"type": "done", "usage": usage})
                return
            name = str(tool.get("tool") or "")
            args = tool.get("args") or {}
            self._emit({"type": "tool_start", "name": name, "args": args})
            try:
                result = await self._execute_tool(name, args)
                text = json.dumps(result, ensure_ascii=False)[:5000]
            except Exception as exc:
                text = json.dumps({"error": str(exc)}, ensure_ascii=False)
            self._emit({"type": "tool_done", "name": name, "result": text[:1500]})
            messages.append({"role": "assistant", "content": content})
            messages.append({"role": "user", "content": "工具结果：" + text})
        self._emit({"type": "done", "usage": {}})

    # ------------------------------------------------------------------
    def _parse_tool(self, content: str) -> Optional[Dict[str, Any]]:
        """从模型输出里提取工具调用。

        兼容多种写法：
          {"tool": "versions.list", "args": {...}}
          {"name": "versions.install", "arguments": {...}}
          {"versions.list": true}
          ```json ... ``` （含前缀说明文字、大小写混写）
        """
        known = {
            "versions.list", "versions.install", "mods.search", "mods.install",
            "mlc.status", "mlc.command", "game.status", "game.give",
            "shortcuts.set", "game.launch", "app.info",
        }
        raw = content.strip()
        raw = re.sub(r"^```(?:json)?\s*", "", raw, flags=re.I)
        raw = re.sub(r"\s*```\s*$", "", raw)
        # 取第一个完整 JSON 对象（允许前面有说明文字）
        depth = 0
        start = -1
        end = -1
        in_str = False
        escape = False
        for idx, ch in enumerate(raw):
            if in_str:
                if escape:
                    escape = False
                elif ch == "\\":
                    escape = True
                elif ch == '"':
                    in_str = False
                continue
            if ch == '"':
                in_str = True
            elif ch == "{":
                if depth == 0:
                    start = idx
                depth += 1
            elif ch == "}":
                depth -= 1
                if depth == 0 and start >= 0:
                    end = idx
                    break
        if start < 0 or end < 0:
            return None
        try:
            data = json.loads(raw[start : end + 1])
        except Exception:
            return None
        if not isinstance(data, dict):
            return None

        def _args_of(obj: Dict[str, Any]) -> Dict[str, Any]:
            value = obj.get("args")
            if value is None:
                value = obj.get("arguments")
            if isinstance(value, str):
                try:
                    value = json.loads(value)
                except Exception:
                    value = {}
            return value if isinstance(value, dict) else {}

        for key in ("tool", "name", "action", "function"):
            value = data.get(key)
            if isinstance(value, str) and value in known:
                return {"tool": value, "args": _args_of(data)}
        for key, value in data.items():
            if key in known:
                return {"tool": key, "args": value if isinstance(value, dict) else {}}
        return None

    async def _execute_tool(self, name: str, args: Dict[str, Any]) -> Any:
        args = args if isinstance(args, dict) else {}
        if name == "versions.list":
            return await self.bridge._versions_installed()
        if name == "versions.install":
            return await self.bridge._versions_install(
                str(args.get("version_id") or ""),
                str(args.get("loader") or ""),
                str(args.get("loader_version") or ""),
            )
        if name == "mods.search":
            instance = self._default_instance()
            rows = await self.bridge._mods_search(
                str(args.get("query") or ""),
                "mod",
                str(instance.get("version") or args.get("mc_version") or ""),
                str(instance.get("loader") or "fabric"),
            )
            items = []
            for row in (rows or [])[:8]:
                items.append({
                    "slug": row.get("slug", ""),
                    "title": row.get("title", ""),
                    "description": row.get("description", ""),
                    "icon": row.get("icon", ""),
                    "downloads": row.get("downloads", 0),
                    "author": row.get("author", ""),
                    "url": row.get("url", ""),
                })
            self._emit({"type": "mods", "items": items})
            return rows
        if name == "mods.install":
            instance = self._default_instance()
            return await self.bridge._mods_install(
                str(args.get("slug") or ""),
                str(instance.get("id") or args.get("instance") or ""),
                "mod",
                str(instance.get("loader") or "fabric"),
                str(args.get("version_id") or ""),
            )
        if name == "mlc.status":
            return await self.bridge._mlc_state()
        if name == "mlc.command":
            return await self.bridge._game_command(str(args.get("command") or ""))
        if name == "game.give":
            item = str(args.get("item") or "minecraft:diamond")
            count = int(args.get("count") or 1)
            return await self.bridge._game_command(f"/give @s {item} {count}")
        if name == "game.launch":
            rows = self.bridge._ctx.versions.list_installed()
            ids = {str(r.get("id")) for r in rows if r.get("id")}
            vid = str(args.get("version_id") or getattr(self.bridge, "_selected_version", "") or "")
            if vid and vid not in ids:
                raise ValueError(f"版本未安装：{vid}")
            if not vid:
                vid = str(rows[0].get("id")) if rows else ""
            if not vid:
                raise ValueError("没有已安装版本")
            selected = self.bridge._ctx.accounts.current()
            username = getattr(selected, "username", "") or "Player"
            return await self.bridge._launch(vid, username)
        if name == "shortcuts.set":
            if "slot" not in args:
                raise ValueError("缺少 slot（0-9）")
            slot = int(args.get("slot"))
            if slot not in range(0, 10):
                raise ValueError("slot 必须是 0-9")
            cfg = self.bridge._read_tools_config()
            favorites = [f for f in (cfg.get("favorites") or []) if f.get("slot") != slot]
            cmd = str(args.get("command") or "").strip()
            if not cmd.startswith("/"):
                cmd = "/" + cmd
            favorites.append({"slot": slot, "title": str(args.get("title") or cmd), "cmd": cmd})
            await self.bridge._tools_save_config(favorites, cfg.get("paletteKey") or "Q")
            entries = [
                {"slot": f.get("slot"), "text": f.get("cmd", ""), "title": f.get("title", "")}
                for f in favorites if f.get("slot") is not None
            ]
            bind = await self.bridge._tools_bind_hotkeys(entries, cfg.get("paletteKey") or "Q")
            return {
                "ok": bool(bind.get("ok")),
                "slot": slot,
                "command": cmd,
                "bind": bind,
                "message": "已绑定" if bind.get("ok") else ("绑定失败：" + str(bind.get("error") or bind.get("failed") or "")),
            }
        if name == "game.status":
            return await self.bridge._game_running()
        if name == "app.info":
            return await self.bridge._app_info()
        if name.startswith(("versions.delete", "mods.delete", "settings.")):
            if not self._is_admin():
                raise PermissionError("该操作仅管理员可用")
        raise ValueError(f"未知工具：{name}")

    def _default_instance(self) -> Dict[str, Any]:
        try:
            rows = self.bridge._ctx.versions.list_installed()
        except Exception:
            rows = []
        return rows[0] if rows else {}

    async def _quota_guard(self) -> None:
        session = self._session()
        async with aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=20)) as http:
            async with http.get(
                ACCOUNT_BASE + "/api/ai/quota", headers={"Authorization": f"Bearer {session}"}
            ) as resp:
                if resp.status != 200:
                    return
                data = await resp.json(content_type=None)
        if not data.get("admin") and int(data.get("remaining") or 0) <= 0:
            raise RuntimeError("今日 10000 tokens 已用完，0 点自动重置")

    async def _stream_once(self, session: str, model: str, messages: List[Dict[str, Any]]):
        payload = {"model": model, "messages": messages, "stream": True}
        headers = {"Authorization": f"Bearer {session}", "Content-Type": "application/json"}
        content = ""
        reasoning = ""
        usage: Dict[str, Any] = {}
        timeout = aiohttp.ClientTimeout(total=600)
        async with aiohttp.ClientSession(timeout=timeout) as http:
            async with http.post(ACCOUNT_BASE + "/api/chat", json=payload, headers=headers) as resp:
                if resp.status != 200:
                    text = await resp.text()
                    try:
                        data = json.loads(text)
                        message = (data.get("error") or {}).get("message") or text
                    except Exception:
                        message = text
                    raise RuntimeError(str(message)[:300])
                async for raw in resp.content:
                    line = raw.decode("utf-8", "replace").strip()
                    if not line.startswith("data:"):
                        continue
                    data_text = line[5:].strip()
                    if not data_text or data_text == "[DONE]":
                        continue
                    try:
                        obj = json.loads(data_text)
                    except Exception:
                        continue
                    if obj.get("done"):
                        usage = (obj.get("usage") or {})
                        continue
                    choices = obj.get("choices") or [{}]
                    delta = (choices[0] or {}).get("delta") or {}
                    think = delta.get("reasoning") or delta.get("reasoning_content") or ""
                    if think:
                        reasoning += think
                        self._emit({"type": "reasoning", "text": think})
                    piece = delta.get("content") or ""
                    if piece:
                        content += piece
                        self._emit({"type": "delta", "text": piece})
        return content, reasoning, usage
