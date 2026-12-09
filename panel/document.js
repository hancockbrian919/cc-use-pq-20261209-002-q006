export function documentFor(mode) {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>键盘工作流调校台</title>
<link rel="stylesheet" href="/studio.css">
</head>
<body>
<header class="masthead">
  <a href="/" class="brand"><span class="key-logo" aria-hidden="true">⌘</span> 键盘工作流调校台</a>
  <span class="mast-detail">物理键位 · 档案管理</span>
</header>
<main class="workspace">
  <aside class="sidebar" aria-label="档案">
    <h2>工作档案</h2>
    <div id="profiles"><p class="muted">正在载入档案</p></div>
  </aside>
  <section class="content" aria-labelledby="profile-title">
    <div class="profile-header">
      <h1 id="profile-title">工作档案</h1>
      <p id="profile-subtitle"></p>
    </div>
    <nav id="navigation" aria-label="档案功能">
      <button type="button" data-view="overview">正式配置</button>
      <button type="button" data-view="editor">编辑绑定</button>
      <button type="button" data-view="trial">试按回放</button>
    </nav>
    <p id="status" role="status" aria-live="polite"></p>
    <div id="view"></div>
  </section>
</main>
<script type="module" src="/bundles/${mode}/entry.js"></script>
</body>
</html>`;
}
