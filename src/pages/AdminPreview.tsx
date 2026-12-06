import { useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import WorkbenchAdmin from "./WorkbenchAdmin";
import { createAdminPreviewApi } from "./admin-preview-api";
import "./workbench.css";

/** Public, deliberately fake login. This never creates a WorkbenchSession. */
export default function AdminPreview() {
  const [api, setApi] = useState(() => createAdminPreviewApi());
  const [loggedIn, setLoggedIn] = useState(false);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  function login(event: FormEvent) {
    event.preventDefault();
    if (username !== "preview-admin" || password !== "preview-only") {
      setError("请输入本页公开的演示账号；不要输入真实账号密码。"); return;
    }
    setLoggedIn(true); setPassword(""); setError("");
  }
  function reset() { setApi(createAdminPreviewApi()); }
  return <section className="workbench" aria-label="管理员演示">
    <div className="wb-card" role="note">
      <h1>管理员界面演示</h1>
      <p>模拟数据 · 不连接后台 · 不代表真实登录。所有操作仅保留在当前页面内存，刷新或退出即重置。</p>
      <p>这里复用网站已有的管理员管理界面。真实登录后的选文、笔记、反馈和小马 AI 联调，请使用本地工作台账号。</p>
      <Link to="/">返回网站阅读</Link>
    </div>
    {!loggedIn ? <form className="wb-card" onSubmit={login}>
      <h2>进入管理员演示</h2>
      <p>公开演示账号：<code>preview-admin</code>　演示密码：<code>preview-only</code></p>
      <label>演示用户名<input autoComplete="off" value={username} onChange={e => setUsername(e.target.value)} required /></label>
      <label>演示密码<input type="password" autoComplete="off" value={password} onChange={e => setPassword(e.target.value)} required /></label>
      <button type="submit">登录演示</button>{error && <p role="alert">{error}</p>}
    </form> : <>
      <div className="wb-card"><p>当前演示身份：preview-admin · 管理员</p>
        <button onClick={reset}>重置模拟数据</button>{" "}
        <button onClick={() => { setLoggedIn(false); reset(); }}>退出演示</button>
      </div>
      <WorkbenchAdmin key={api.id} api={api.client} available />
    </>}
  </section>;
}
