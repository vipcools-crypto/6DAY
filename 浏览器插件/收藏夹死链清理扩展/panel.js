/* 收藏夹死链清理 - 完整面板 */
(function(){
  const $ = s => document.querySelector(s);
  let tree = [], selectedFolder = null, results = [], checked = new Set();
  let collapsed = new Set(), expanded = new Set(), treeAllCollapsed = false;
  let running = false, stopFlag = false, filter = 'all', lastRender = 0;

  const STATUS = {
    ok:{label:'可访问', cls:'ok'}, dead:{label:'失效', cls:'dead'},
    restricted:{label:'访问受限', cls:'restricted'}, error:{label:'服务异常', cls:'error'},
    skip:{label:'已跳过', cls:'skip'}, invalid:{label:'无效', cls:'invalid'}
  };
  const isBad = st => ['dead','restricted','error','invalid'].includes(st);
  const esc = s => String(s||'').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

  async function init(){
    tree = await getBookmarkTree();
    const cfg = await chrome.storage.local.get(['timeout','workers','includeSub','folder','collapsed','expanded','treeAllCollapsed']);
    if(cfg.timeout) $('#timeout').value = cfg.timeout;
    if(cfg.workers) $('#workers').value = cfg.workers;
    if(cfg.includeSub === false) $('#includeSub').checked = false;
    $('#downloadBackup').checked = false;
    collapsed = new Set(cfg.collapsed || []);
    expanded = new Set(cfg.expanded || []);
    treeAllCollapsed = !!cfg.treeAllCollapsed;
    selectedFolder = cfg.folder && findNode(tree, cfg.folder) ? cfg.folder : tree[0]?.id;
    ensureAncestorsExpanded(selectedFolder);
    renderTree();
    renderFolderOptions();
    bindEvents();
    if(location.search.includes('autostart=1')) start();
  }

  function allFolderIds(nodes, out){
    out = out || [];
    for(const n of nodes){
      if(!n.url){ out.push(n.id); if(n.children) allFolderIds(n.children, out); }
    }
    return out;
  }

  function ensureAncestorsExpanded(id){
    function walk(nodes, chain){
      for(const n of nodes){
        if(n.id === id){
          chain.forEach(x => { expanded.add(x); collapsed.delete(x); });
          return true;
        }
        if(n.children && !n.url && walk(n.children, chain.concat([n.id]))) return true;
      }
      return false;
    }
    walk(tree, []);
  }

  function isExpanded(id, depth){
    if(expanded.has(id)) return true;
    if(collapsed.has(id)) return false;
    return depth <= 1; // 默认展开根与一级文件夹，更深层默认收起
  }

  function saveTreeState(){
    chrome.storage.local.set({collapsed:[...collapsed], expanded:[...expanded], treeAllCollapsed});
  }

  function updateTreeToggle(){
    $('#btnTreeToggle').textContent = treeAllCollapsed ? '全部展开' : '全部收起';
  }

  function renderTree(){
    const box = $('#tree');
    box.innerHTML = '';
    function draw(nodes, depth){
      for(const n of nodes){
        const isFolder = !n.url;
        const hasKids = isFolder && n.children && n.children.length > 0;
        const open = isFolder && isExpanded(n.id, depth);
        const cnt = isFolder ? countUrls([n]) : 0;
        const row = document.createElement('div');
        row.className = 'tree-row' + (n.id === selectedFolder ? ' active' : '');
        row.style.paddingLeft = (4 + depth * 14) + 'px';
        row.dataset.id = n.id;
        row.innerHTML = isFolder
          ? `<span class="tree-arrow ${hasKids?'clickable':''}" data-toggle="${n.id}" title="${hasKids?(open?'收起':'展开'):''}">${hasKids?(open?'▾':'▸'):''}</span>
             <span class="tree-ico">📁</span><span class="tree-name">${esc(n.title||'未命名')}</span>
             <span class="tree-count">${cnt}</span>`
          : `<span class="tree-arrow"></span><span class="tree-ico">🔗</span><span class="tree-name">${esc(n.title||n.url)}</span>`;
        const arrow = row.querySelector('[data-toggle]');
        if(arrow){
          arrow.onclick = e => {
            e.stopPropagation();
            if(open){ collapsed.add(n.id); expanded.delete(n.id); }
            else { expanded.add(n.id); collapsed.delete(n.id); }
            treeAllCollapsed = false;
            saveTreeState();
            renderTree();
          };
        }
        row.onclick = () => {
          if(!isFolder) return;
          selectedFolder = n.id;
          chrome.storage.local.set({folder:n.id});
          renderTree();
          $('#folderLabel').value = n.id;
        };
        box.appendChild(row);
        if(open && hasKids) draw(n.children, depth + 1);
      }
    }
    draw(tree, 0);
    updateTreeToggle();
  }

  function renderFolderOptions(){
    const sel = $('#folderLabel');
    sel.innerHTML = '';
    function draw(nodes, depth){
      for(const n of nodes){
        if(!n.url){
          const op = document.createElement('option');
          op.value = n.id;
          op.textContent = '　'.repeat(depth) + '📁 ' + (n.title || '未命名') + ' (' + countUrls([n]) + ')';
          sel.appendChild(op);
          if(n.children) draw(n.children, depth + 1);
        }
      }
    }
    draw(tree, 0);
    sel.value = selectedFolder || '';
  }

  function saveOpts(){
    chrome.storage.local.set({
      timeout: +$('#timeout').value || 8,
      workers: +$('#workers').value || 10,
      includeSub: $('#includeSub').checked
    });
  }

  async function start(){
    if(running) return;
    saveOpts();
    const node = findNode(tree, selectedFolder);
    if(!node){ alert('请先选择一个文件夹'); return; }
    const items = collectItems([node], $('#includeSub').checked, node.title);
    if(!items.length){ alert('该文件夹下没有可检测的网址'); return; }
    running = true; stopFlag = false;
    results = []; checked = new Set();
    $('#btnStart').style.display = 'none';
    $('#btnStop').style.display = '';
    $('#progressWrap').classList.add('on');
    $('#stats').style.display = 'grid';
    $('#resultHead').style.display = 'grid';
    $('#foot').style.display = 'flex';
    $('#resultList').innerHTML = '<div class="empty"><div class="big">🔍</div>正在检测 ' + items.length + ' 个网址…</div>';
    updateStats();
    renderList();

    const timeout = (+$('#timeout').value || 8) * 1000;
    const workers = +$('#workers').value || 10;
    await runChecks(items, {timeout, workers, shouldStop:()=>stopFlag}, (r, done, total) => {
      results.push(r);
      if(isBad(r.status) && r.status !== 'restricted') checked.add(r.id);
      $('#progressFill').style.width = (done / total * 100) + '%';
      $('#progressNum').textContent = done + ' / ' + total;
      $('#progressMsg').textContent = stopFlag ? '正在停止…' : ('正在检测：' + r.title.slice(0, 40));
      if(performance.now() - lastRender > 160 || done === total){
        lastRender = performance.now();
        updateStats();
        renderList();
      }
    });
    running = false;
    $('#btnStart').style.display = '';
    $('#btnStop').style.display = 'none';
    updateStats();
    renderList();
  }

  function updateStats(){
    const c = {total:results.length, ok:0, dead:0, restricted:0, error:0};
    for(const r of results) if(c[r.status] !== undefined) c[r.status]++;
    $('#sTotal').textContent = c.total;
    $('#sOk').textContent = c.ok;
    $('#sDead').textContent = c.dead;
    $('#sRestricted').textContent = c.restricted;
    $('#sError').textContent = c.error;
    $('#selCount').textContent = checked.size;
    $('#btnDelete').disabled = checked.size === 0;
    $('#btnBackupBad').disabled = results.filter(r => isBad(r.status)).length === 0;
  }

  function visibleRows(){
    const q = $('#search').value.trim().toLowerCase();
    return results.filter(r => {
      if(filter === 'all') return true;
      if(filter === 'bad') return isBad(r.status);
      if(filter === 'ok') return r.status === 'ok';
      return r.status === filter;
    }).filter(r => !q || r.title.toLowerCase().includes(q) || r.url.toLowerCase().includes(q) || r.reason.toLowerCase().includes(q));
  }

  function renderList(){
    const rows = visibleRows();
    const box = $('#resultList');
    if(!rows.length){
      box.innerHTML = '<div class="empty"><div class="big">' + (results.length ? '🔎' : '📁') + '</div>' +
        (results.length ? '当前筛选条件下没有结果' : '在左侧选择一个文件夹，然后点击「开始检测」') + '</div>';
      $('#checkAll').checked = false;
      return;
    }
    box.innerHTML = rows.map(r => {
      const st = STATUS[r.status] || STATUS.skip;
      const canDel = isBad(r.status);
      return `<div class="row ${isBad(r.status)?'bad':''}" data-id="${r.id}">
        <div>${canDel ? `<input type="checkbox" class="ck" data-id="${r.id}" ${checked.has(r.id)?'checked':''}>` : ''}</div>
        <div><span class="tag ${st.cls}">${st.label}</span></div>
        <div>
          <div class="title" title="${esc(r.title)}">${esc(r.title)}</div>
          <div class="url" title="${esc(r.url)}">${esc(r.url)}</div>
        </div>
        <div class="reason" title="${esc(r.reason)}">${esc(r.reason)}</div>
        <div class="row-actions">
          <a href="${esc(r.url)}" target="_blank" rel="noopener">打开</a>
          <a href="#" class="copy" data-url="${esc(r.url)}">复制</a>
        </div>
      </div>`;
    }).join('');
    const delable = rows.filter(r => isBad(r.status));
    $('#checkAll').checked = delable.length > 0 && delable.every(r => checked.has(r.id));
  }

  function download(filename, content, mime){
    const blob = new Blob([content], {type:mime || 'text/plain;charset=utf-8'});
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  }

  function toBookmarkHtml(nodes, indent){
    indent = indent || '';
    let out = [];
    for(const n of nodes){
      if(n.url){
        out.push(`${indent}<DT><A HREF="${esc(n.url).replace(/"/g,'&quot;')}">${esc(n.title||n.url)}</A>`);
      } else if(n.children){
        out.push(`${indent}<DT><H3>${esc(n.title||'未命名')}</H3>`);
        out.push(`${indent}<DL><p>`);
        out.push(toBookmarkHtml(n.children, indent + '    '));
        out.push(`${indent}</DL><p>`);
      }
    }
    return out.join('\n');
  }

  function wrapHtml(body){
    return '<!DOCTYPE NETSCAPE-Bookmark-file-1>\n<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">\n' +
      '<TITLE>Bookmarks</TITLE>\n<H1>Bookmarks</H1>\n<DL><p>\n' + body + '\n</DL><p>\n';
  }

  let toastTimer;
  function showToast(msg, type){
    const el = $('#toast');
    el.textContent = msg;
    el.className = 'toast show' + (type ? ' ' + type : '');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
  }

  async function deleteChecked(){
    const ids = [...checked];
    if(!ids.length) return;
    const items = results.filter(r => ids.includes(r.id));
    const wantBackup = $('#downloadBackup').checked;

    let ok = 0, fail = 0;
    const deleted = [];
    for(const id of ids){
      try{ await chrome.bookmarks.remove(id); ok++; deleted.push(id); }
      catch(e){ fail++; }
    }
    if(wantBackup && ok){
      const ts = new Date().toISOString().slice(0,16).replace(/[:T]/g,'-');
      const removed = new Set(deleted);
      const backupBody = items.filter(i => removed.has(i.id)).map(i =>
        `<DT><A HREF="${esc(i.url).replace(/"/g,'&quot;')}">${esc(i.title)}</A>`).join('\n');
      download(`收藏夹删除备份_${ts}.html`, wrapHtml(backupBody), 'text/html;charset=utf-8');
    }
    results = results.filter(r => !deleted.includes(r.id));
    checked.clear();
    tree = await getBookmarkTree();
    renderTree(); renderFolderOptions();
    updateStats(); renderList();
    showToast(`已删除 ${ok} 条收藏` + (fail ? `，${fail} 条失败` : '') +
      (wantBackup && ok ? '，备份文件已下载' : ''), fail ? 'warn' : '');
  }

  function exportBad(){
    const bad = results.filter(r => isBad(r.status));
    if(!bad.length) return;
    const head = '标题,网址,状态,原因,文件夹\n';
    const lines = bad.map(r => [r.title, r.url, (STATUS[r.status]||{}).label||r.status, r.reason, r.folder]
      .map(v => '"' + String(v||'').replace(/"/g,'""') + '"').join(','));
    download('不可访问收藏清单.csv', '\uFEFF' + head + lines.join('\n'), 'text/csv;charset=utf-8');
  }

  function bindEvents(){
    $('#btnTreeToggle').onclick = () => {
      const ids = allFolderIds(tree);
      treeAllCollapsed = !treeAllCollapsed;
      collapsed.clear(); expanded.clear();
      if(treeAllCollapsed){
        ids.forEach(id => collapsed.add(id));
        if(selectedFolder) ensureAncestorsExpanded(selectedFolder);
      }else{
        ids.forEach(id => expanded.add(id));
      }
      saveTreeState();
      renderTree();
    };
    $('#btnStart').onclick = start;
    $('#btnStop').onclick = () => { stopFlag = true; };
    $('#folderLabel').onchange = e => {
      selectedFolder = e.target.value;
      chrome.storage.local.set({folder:selectedFolder});
      renderTree();
    };
    $('#checkAll').onchange = e => {
      const rs = visibleRows().filter(r => isBad(r.status));
      const all = rs.every(r => checked.has(r.id));
      for(const r of rs){ if(all) checked.delete(r.id); else checked.add(r.id); }
      updateStats(); renderList();
    };
    $('#resultList').addEventListener('change', e => {
      if(!e.target.classList.contains('ck')) return;
      const id = e.target.dataset.id;
      if(e.target.checked) checked.add(id); else checked.delete(id);
      updateStats();
      const rs = visibleRows().filter(r => isBad(r.status));
      $('#checkAll').checked = rs.length > 0 && rs.every(r => checked.has(r.id));
    });
    $('#resultList').addEventListener('click', e => {
      const cp = e.target.closest('.copy');
      if(cp){ e.preventDefault(); navigator.clipboard.writeText(cp.dataset.url); cp.textContent = '已复制'; setTimeout(()=>cp.textContent='复制',1200); }
    });
    $('#filters').addEventListener('click', e => {
      const b = e.target.closest('.filter');
      if(!b) return;
      filter = b.dataset.f;
      document.querySelectorAll('.filter').forEach(x => x.classList.toggle('on', x === b));
      renderList();
    });
    let st;
    $('#search').oninput = () => { clearTimeout(st); st = setTimeout(renderList, 120); };
    $('#btnDelete').onclick = deleteChecked;
    $('#btnBackupBad').onclick = exportBad;
    $('#btnExportAll').onclick = async () => {
      const raw = await chrome.bookmarks.getTree();
      function norm(nodes){
        return nodes.map(n => n.url ? {title:n.title,url:n.url} : {title:n.title,children:norm(n.children||[])});
      }
      const ts = new Date().toISOString().slice(0,10);
      download(`收藏夹完整备份_${ts}.html`, wrapHtml(toBookmarkHtml(norm(raw))), 'text/html;charset=utf-8');
    };
  }

  init();
})();
