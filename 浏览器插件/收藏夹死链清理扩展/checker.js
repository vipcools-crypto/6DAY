/* 收藏夹树读取与网址可达性检测（扩展页面内运行） */

async function getBookmarkTree(){
  const roots = await chrome.bookmarks.getTree();
  // 过滤掉浏览器自动生成的根，保留 书签栏 / 其他书签 / 移动设备书签
  return roots.map(r => ({
    id: r.id,
    title: r.title || '收藏夹',
    children: (r.children || []).map(normalize)
  }));
}

function normalize(n){
  const node = { id:n.id, title:n.title || '', url:n.url || '', children:[] };
  if(n.children) node.children = n.children.map(normalize);
  return node;
}

function countUrls(nodes){
  let c = 0;
  (function walk(ns){
    for(const n of ns){
      if(n.url) c++;
      else if(n.children) walk(n.children);
    }
  })(nodes);
  return c;
}

function collectItems(nodes, includeSub, folderPath){
  const out = [];
  (function walk(ns, path){
    for(const n of ns){
      const p = path ? path + ' / ' + n.title : n.title;
      if(n.url){
        out.push({ id:n.id, title:n.title || n.url, url:n.url, folder:path || folderPath || '' });
      } else if(n.children && includeSub){
        walk(n.children, p);
      }
    }
  })(nodes, folderPath || '');
  return out;
}

function findNode(nodes, id){
  for(const n of nodes){
    if(n.id === id) return n;
    if(n.children){
      const r = findNode(n.children, id);
      if(r) return r;
    }
  }
  return null;
}

async function checkOne(item, timeoutMs){
  const url = (item.url || '').trim();
  if(!url) return {...item, status:'invalid', code:'', reason:'空地址'};
  if(!/^https?:\/\//i.test(url)) return {...item, status:'skip', code:'', reason:'非 http(s) 协议'};
  let lastErr = '';
  for(const method of ['HEAD','GET']){
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try{
      const opt = {
        method,
        redirect:'follow',
        cache:'no-store',
        signal:ctrl.signal,
        headers: method === 'GET' ? { 'Range':'bytes=0-0' } : {}
      };
      const resp = await fetch(url, opt);
      clearTimeout(timer);
      const code = resp.status;
      if(code >= 200 && code < 400) return {...item, status:'ok', code:String(code), reason:'正常'};
      if(method === 'HEAD' && [400,403,405,501].includes(code)){
        lastErr = 'HTTP ' + code;
        continue;
      }
      let status, reason;
      if(code === 404 || code === 410){ status='dead'; reason='页面不存在'; }
      else if(code === 401 || code === 403){ status='restricted'; reason='需要登录或禁止访问'; }
      else if(code === 429){ status='restricted'; reason='访问过于频繁'; }
      else if(code >= 500){ status='error'; reason='服务器错误 ' + code; }
      else { status='restricted'; reason='HTTP ' + code; }
      return {...item, status, code:String(code), reason};
    }catch(e){
      clearTimeout(timer);
      lastErr = e && e.name === 'AbortError' ? '连接超时' : (e && e.message ? e.message : '网络错误');
      if(method === 'HEAD') continue;
      let reason = '无法连接';
      if(/TIMED_OUT|超时|aborted/i.test(lastErr)) reason = '连接超时';
      else if(/NAME_NOT_RESOLVED|ENOTFOUND/i.test(lastErr)) reason = '域名无法解析';
      else if(/CONNECTION_REFUSED|ECONNREFUSED/i.test(lastErr)) reason = '连接被拒绝';
      else if(/SSL|CERT/i.test(lastErr)) reason = '证书或 HTTPS 错误';
      return {...item, status:'dead', code:'', reason};
    }
  }
  return {...item, status:'dead', code:'', reason:lastErr || '无法访问'};
}

async function runChecks(items, opts, onItem){
  const results = new Array(items.length);
  let cursor = 0, done = 0;
  const workers = Math.max(1, Math.min(opts.workers || 10, 20));
  async function worker(){
    while(true){
      if(opts.shouldStop && opts.shouldStop()) break;
      const i = cursor++;
      if(i >= items.length) break;
      const r = await checkOne(items[i], opts.timeout || 8000);
      results[i] = r;
      done++;
      if(onItem) onItem(r, done, items.length);
    }
  }
  await Promise.all(Array.from({length:workers}, worker));
  return results;
}
