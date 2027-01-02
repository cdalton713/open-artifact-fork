/**
 * The preview pane of the MCP Apps cards: a picture of the artifact with its pages, and charts of a dashboard's saved
 * tables, from `ArtifactPreview`. The preview card (`mcp-preview.ts`) is this under a title bar; the live view
 * (`mcp-app.ts`) shows it when its host keeps the live page out. It uses the cards' shared script and colours
 * (`mcp-card.ts` in the protocol package).
 *
 * The picture follows the artifact: while the card is on screen it asks now and then whether the content changed
 * (`since`: the stamp of what it shows), which costs the daemon no browser; a new picture comes only when it did. An
 * older daemon gives no stamp, and then nothing is asked. Nor is it with `watches: false`, for a host that checks each
 * call with the person or a model: there a new picture comes with Refresh.
 */

/** Its styles. The colours are the cards' (`CARD_THEME_CSS`). */
export const PANE_CSS = `
nav,#filters,#tabs{display:flex;align-items:center;gap:8px}
nav{padding:10px 12px}
nav button,#pane button,#pane select{font:inherit;color:inherit;background:var(--bg);border:1px solid var(--edge);border-radius:7px;height:30px;padding:0 9px;min-width:0;cursor:pointer}
#pane button{display:flex;align-items:center;justify-content:center;font-weight:500;white-space:nowrap;gap:5px}
#pane svg{width:16px;height:16px;fill:none;stroke:currentColor;stroke-linecap:round;stroke-linejoin:round;stroke-width:1.65}
#pane .icon{width:30px;padding:0;flex:none}
#pane button:hover:enabled,#pane select:hover{background:var(--sub);border-color:var(--muted)}
#pane button:disabled{opacity:.38;cursor:default}
#caption{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#caption,#status,#total{color:var(--muted)}
#status{padding:14px;text-align:center;overflow-wrap:anywhere}
/* The room of the picture to come, so that the conversation does not move when it does. */
#status.first{display:grid;place-items:center;aspect-ratio:1100/680;max-height:430px}
#status,#image,#plot,#pager{border-top:1px solid var(--edge)}
#status,#image{background:var(--sub)}
#image{display:block;width:100%;max-height:430px;object-fit:contain}
#position{font-variant-numeric:tabular-nums;min-width:46px;text-align:center}
#tabs{padding:0 12px 9px;gap:4px}
#tabs button{border-color:transparent}
#tabs button[aria-pressed=true]{background:color-mix(in srgb,var(--accent) 11%,transparent);color:var(--accent)}
#plot{padding:12px}
#filters select{flex:1;text-overflow:ellipsis}
#detail{display:block;min-height:20px;margin:12px 4px 6px;font-weight:600;overflow-wrap:anywhere}
#bars{max-height:285px;overflow:auto;padding:3px}
#bars button{display:grid;grid-template-columns:27% 1fr 20%;gap:10px;text-align:left;width:100%;font-weight:400;border:0;height:29px;padding:0 5px}
#bars button[aria-pressed=true]{background:var(--sub)}
#bars span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#bars span:last-child{text-align:right;font-variant-numeric:tabular-nums}
.track{position:relative;height:20px}
.track:before{content:'';position:absolute;left:var(--zero);width:1px;height:100%;background:var(--edge)}
.track i{position:absolute;top:4px;height:12px;border-radius:2px;background:var(--accent)}
#total{margin:8px 4px 0;font-size:12px}
@media(max-width:380px){nav{padding:8px;gap:5px}}`;

/** Its elements. */
export const PANE_HTML = `<div id="pane">
<div id="tabs" hidden><button id="preview"></button><button id="charts"></button></div>
<div id="status" role="status" hidden></div>
<img id="image" hidden alt="">
<section id="plot" hidden>
  <div id="filters"><select id="dataset"></select><select id="metric"></select></div>
  <output id="detail"></output><div id="bars"></div><div id="total"></div>
</section>
<nav id="pager" hidden>
<span id="caption"></span>
<button class="icon" id="prev"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="m12 4-6 6 6 6"/></svg></button>
<span id="position" aria-live="polite"></span>
<button class="icon" id="next"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="m8 4 6 6-6 6"/></svg></button>
</nav>
</div>`;

/**
 * Its script: `const pane = previewPane({ shown, failed, busy, watches })`, once the page has {@link PANE_HTML}.
 *
 * - `pane.open(artifact, at, first)`: shows `artifact` (`{ url, title }`), at a page and chart kept earlier (`at`).
 *   `first`, when the host already has one, is an `ArtifactPreview` answer whose page is shown without a call.
 * - `pane.close()`: nothing to show any more.
 * - `pane.refresh()`: a new picture of the page shown.
 * - `pane.place()`: the fragment of the page shown (`#slide-~id`), for its address in the browser.
 * - `pane.relabel()`: the words again, after the language changed.
 * - `shown()`: a picture or chart is there (after each load); `failed(code)`: none, and the pane says why;
 *   `busy(on)`: a load began or ended; `watches`: `false` to never ask for changes.
 * Moving to another page or chart tells the model what the person looks at, and what the host should keep.
 */
export const PANE_JS = String.raw`
function previewPane({shown, failed, busy, watches}) {
  /* How often a card on screen asks whether the artifact changed: at first, and at most, each quiet answer waiting longer. */
  const WATCH_MS = 20000, WATCH_MAX_MS = 300000;
  let artifact = null, page = 1, count = 1, place = '', title = '', stamp = '', loading = false, current = 0;
  let wait = WATCH_MS, watchTimer = 0, asked = 0, misses = 0, onScreen = true, wanted = null, tables = null;
  const pages = new Map();

  function status(text, first) {
    $('status').textContent = text;
    $('status').hidden = !text;
    $('status').classList.toggle('first', !!first);
  }
  /* Only a passing failure is worth a refresh. */
  function why(code) {
    if (code === 'no_browser') return tr('Preview unavailable: it needs Chrome, Chromium or Edge on the computer that runs Open Artifacts. Open the artifact in your browser instead.','无法预览：运行 Open Artifacts 的电脑上需要有 Chrome、Chromium 或 Edge。请在浏览器打开。');
    if (code === 'unsupported') return tr('Preview unavailable: this kind of artifact has no preview here. Open it in your browser.','无法预览：这类作品在这里没有预览，请在浏览器打开。');
    if (code === 'not_found') return tr('Preview unavailable: this artifact is no longer in the library.','无法预览：作品库里已经没有这个作品。');
    return tr('Preview unavailable. Refresh or open in your browser.','暂时无法预览，请刷新或在浏览器打开。');
  }
  function tab(plot) {
    $('image').hidden = plot || !$('image').hasAttribute('src');
    $('plot').hidden = !plot;
    $('preview').setAttribute('aria-pressed',String(!plot));
    $('charts').setAttribute('aria-pressed',String(plot));
  }
  function choices(select, items) {
    const previous = select.selectedOptions[0]?.text;
    select.replaceChildren(...items.map((item,i) => new Option(item.name,String(i))));
    select.selectedIndex = Math.max(0,items.findIndex(item => item.name === previous));
  }
  /* Selects the choice of this name, when there is one. */
  function choose(select, name) {
    const at = [...select.options].findIndex(option => option.text === name);
    if (at >= 0) select.selectedIndex = at;
  }
  function chart(datasets) {
    const dataset = $('dataset'), metric = $('metric');
    choices(dataset, datasets);
    if (wanted?.dataset) choose(dataset, wanted.dataset);
    const series = moved => {
      const table = datasets[dataset.selectedIndex];
      choices(metric, table.series);
      if (wanted?.metric) choose(metric, wanted.metric);
      const plot = again => {
        draw(table,table.series[metric.selectedIndex]);
        if (again) looked();
      };
      metric.onchange = () => plot(true);
      plot(moved);
    };
    dataset.onchange = () => series(true);
    series(false);
  }
  function draw(table, series) {
    const bars = $('bars');
    const previous = bars.querySelector('[aria-pressed=true] span')?.textContent;
    bars.replaceChildren();
    const numbers = series.values.filter(Number.isFinite);
    const low = Math.min(0,...numbers), high = Math.max(0,...numbers);
    const percent = v => (v-low) / (high-low || 1) * 100;
    bars.style.setProperty('--zero',percent(0)+'%');
    const fmt = new Intl.NumberFormat(document.documentElement.lang,{maximumSignificantDigits:8});
    let selected;
    series.values.forEach((value, i) => {
      const row = document.createElement('button');
      const label = document.createElement('span'), track = document.createElement('span'), number = document.createElement('span');
      label.textContent = table.labels[i];
      number.textContent = value == null ? '—' : fmt.format(value);
      row.title = label.textContent + ' · ' + series.name + '  ' + (value ?? '—');
      row.setAttribute('aria-pressed','false');
      track.className = 'track';
      if (value) {
        const bar = document.createElement('i');
        bar.style.left = percent(Math.min(value,0))+'%';
        bar.style.width = Math.abs(percent(value)-percent(0))+'%';
        if (value < 0) bar.style.background = 'var(--negative)';
        track.append(bar);
      }
      row.append(label,track,number);
      row.onfocus = row.onclick = row.onpointerenter = () => {
        selected?.setAttribute('aria-pressed','false');
        row.setAttribute('aria-pressed','true');
        selected = row;
        $('detail').textContent = row.title;
      };
      bars.append(row);
    });
    bars.scrollTop = 0;
    const index = Math.max(0,table.labels.indexOf(previous));
    bars.children[index]?.onclick();
    const n = series.values.length;
    $('total').textContent = n < table.total ? tr('First '+n+' of '+table.total+' rows','共 '+table.total+' 行，展示前 '+n+' 行') : tr(n+' rows',n+' 行');
  }

  function controls() {
    $('prev').disabled = loading || page <= 1;
    $('next').disabled = loading || page >= count;
    $('position').textContent = page+' / '+count;
    busy(loading);
  }
  function display(result) {
    const picture = /^data:image\/(?:jpeg|png);base64,/.test(result?.image);
    tables = result?.charts?.length > 0 ? result.charts : null;
    if (!picture && !tables) throw new Error();
    const showChart = !!tables && (!$('plot').hidden || !picture || wanted?.charts === true);
    $('image').removeAttribute('src');
    if (picture) {
      $('image').alt = result.title || artifact.title || '';
      $('image').src = result.image;
    }
    $('tabs').hidden = !(tables && picture);
    if (tables) chart(tables);
    tab(showChart);
    wanted = null;
    page = result.page || 1;
    count = result.count || 1;
    title = result.title || '';
    // An older daemon names only a slide.
    place = typeof result.place === 'string' ? result.place : result.slideId ? '#slide-~'+encodeURIComponent(result.slideId) : '';
    stamp = result.stamp || '';
    $('pager').hidden = !result.count;
    $('caption').textContent = title;
    status('');
  }
  /* What the person looks at now, for the model and for the next time this card is drawn. */
  function looked() {
    const charts = !$('plot').hidden && tables;
    const dataset = charts ? $('dataset').selectedOptions[0]?.text : '', metric = charts ? $('metric').selectedOptions[0]?.text : '';
    keepView({v:1, url:artifact.url, page, ...(charts ? {charts:true, dataset, metric} : {})});
    const name = 'the artifact "'+(artifact.title || artifact.url)+'" ('+artifact.url+')';
    tellModel(charts
      ? 'In the preview card of '+name+' the person is looking at the chart of "'+metric+'" in the dataset "'+dataset+'".'
      : 'In the preview card of '+name+' the person is looking at '+(count > 1 ? 'page '+page+' of '+count+(title ? ', "'+title+'"' : '')+(place ? ' ('+place+')' : '') : 'its picture')+'.');
  }
  function keep(number, result) {
    if (pages.size && [...pages.values()].some(other => other.stamp !== result.stamp)) pages.clear();
    if (!result.count) return;
    pages.set(number,result);
    if (pages.size > 5) pages.delete(pages.keys().next().value);
  }
  const call = args => ask('tools/call',{name:'ArtifactPreview',arguments:{url:artifact.url,...args}},40000).then(toolData);
  async function load(number, moved) {
    const request = ++current;
    loading = true;
    clearTimeout(watchTimer);
    controls();
    // Keep the pager in place while the next image loads.
    status($('image').hidden && $('plot').hidden ? tr('Loading preview…','正在加载预览…') : '', true);
    try {
      let result = pages.get(number);
      if (!result) {
        result = await call({page:number});
        if (current !== request) return;
      }
      display(result);
      keep(number,result);
      asked = Date.now();
      wait = WATCH_MS;
      misses = 0;
      shown();
      if (moved) looked();
    } catch (error) {
      if (current !== request) return;
      const {code} = toolError(error);
      // The page shown is gone (a slide was deleted), or the one kept from before is.
      if (code === 'no_page' && number > 1) return load(1);
      status(why(code));
      failed(code || '');
    } finally {
      if (current === request) { loading = false; controls(); watch(); }
    }
  }
  function watch() {
    clearTimeout(watchTimer);
    if (watches === false || !artifact || !stamp || loading || !onScreen || document.hidden || misses > 2) return;
    watchTimer = setTimeout(check, Math.max(1000, asked + wait - Date.now()));
  }
  async function check() {
    const request = current;
    asked = Date.now();
    try {
      const result = await call({page, since:stamp});
      if (current !== request) return;
      misses = 0;
      if (result.unchanged) wait = Math.min(wait * 2, WATCH_MAX_MS);
      else {
        wait = WATCH_MS;
        display(result);
        keep(page,result);
        controls();
        shown();
      }
    } catch (error) {
      if (current !== request) return;
      if (toolError(error).code === 'no_page') return load(1);
      misses++;
    }
    watch();
  }
  /* Back on screen: what it shows may be old by now. */
  function back() {
    wait = WATCH_MS;
    misses = 0;
    watch();
  }
  document.addEventListener('visibilitychange', () => { if (document.hidden) clearTimeout(watchTimer); else back(); });
  if (window.IntersectionObserver) new IntersectionObserver(entries => {
    const now = entries[entries.length - 1].isIntersecting;
    if (now === onScreen) return;
    onScreen = now;
    if (now) back(); else clearTimeout(watchTimer);
  }).observe(document.documentElement);

  function close() {
    current++;
    clearTimeout(watchTimer);
    pages.clear();
    artifact = null;
    page = count = 1;
    place = title = stamp = '';
    loading = false;
    tables = wanted = null;
    $('pager').hidden = $('tabs').hidden = true;
    $('image').removeAttribute('src');
    $('bars').replaceChildren();
    tab(false);
    status('');
  }
  $('preview').onclick = () => { tab(false); looked(); };
  $('charts').onclick = () => { tab(true); looked(); };
  $('prev').onclick = () => load(page-1,true);
  $('next').onclick = () => load(page+1,true);
  $('image').onerror = () => {
    $('image').hidden = true;
    if (!$('tabs').hidden) { tab(true); $('tabs').hidden = true; }
    else { status(why('')); failed(''); }
  };
  addEventListener('keydown',e => {
    if (!artifact || $('pager').hidden || e.altKey || e.ctrlKey || e.metaKey || /^(INPUT|SELECT|TEXTAREA)$/.test(e.target?.tagName)) return;
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault();
      $(e.key === 'ArrowLeft' ? 'prev' : 'next').click();
    }
  });
  return {
    open(next, at, first) {
      close();
      artifact = next;
      wanted = at || null;
      if (first?.image || first?.charts?.length) pages.set(first.page || 1,first);
      load(Number.isSafeInteger(at?.page) && at.page > 0 ? at.page : 1);
    },
    close,
    refresh() { if (artifact) { pages.clear(); load(page); } },
    place: () => place,
    unavailable: () => status(why('')),
    status,
    relabel() {
      for (const [id, label] of [['prev',tr('Previous page','上一页')],['next',tr('Next page','下一页')],['dataset',tr('Dataset','数据集')],['metric',tr('Metric','指标')]]) {
        $(id).title = label;
        $(id).setAttribute('aria-label',label);
      }
      $('preview').textContent = tr('Preview','预览');
      $('charts').textContent = tr('Charts','图表');
      if (tables) chart(tables);
    },
  };
}
`;
