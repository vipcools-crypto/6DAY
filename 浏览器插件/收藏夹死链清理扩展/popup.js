(function(){
  const $ = s => document.querySelector(s);
  let tree = [];
  async function init(){
    tree = await getBookmarkTree();
    const cfg = await chrome.storage.local.get(['folder','includeSub']);
    const sel = $('#folder');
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
    sel.value = cfg.folder && findNode(tree, cfg.folder) ? cfg.folder : (tree[0]?.id || '');
    $('#includeSub').checked = cfg.includeSub !== false;
    const total = countUrls(tree);
    $('#meta').textContent = `共发现 ${total} 条收藏。检测与删除均在本机完成，不上传任何数据。`;
    $('#btnGo').onclick = async () => {
      await chrome.storage.local.set({folder:sel.value, includeSub:$('#includeSub').checked});
      chrome.tabs.create({url:chrome.runtime.getURL('panel.html') + '?autostart=1'});
      window.close();
    };
    $('#btnPanel').onclick = () => {
      chrome.tabs.create({url:chrome.runtime.getURL('panel.html')});
      window.close();
    };
  }
  init();
})();
