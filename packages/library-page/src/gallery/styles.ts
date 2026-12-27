/**
 * The gallery's CSS (Gallery.tsx, GalleryDetail.tsx, TemplateCard.tsx, RecentTemplates.tsx, TemplateUse.tsx,
 * AddMarketplace.tsx, the home page's Templates shelf and the Browse templates… tile, an update's changes in a card's
 * details and in Settings → Types' confirmation): part of `PAGE_CSS`, on the same neutral tokens (`--oa-page-*`).
 */
export const GALLERY_CSS = `
.oa-tile[data-browse=true] .oa-tile-art{background:none;box-shadow:inset 0 0 0 1px var(--oa-page-border-strong,var(--oa-page-border));color:var(--oa-page-text-tertiary)}
.oa-tile[data-browse=true]:hover .oa-tile-art{color:var(--oa-page-text-primary);background:var(--oa-page-hover-bg)}
.oa-tile[data-browse=true] .oa-tile-label{color:var(--oa-page-text-secondary)}
.oa-gallery{display:flex;flex-direction:column;gap:18px;min-width:0;padding-bottom:32px}
.oa-gallery-top{display:flex;flex-wrap:wrap;align-items:center;gap:12px}
.oa-search.oa-gallery-search{flex:1 1 320px;width:auto;max-width:460px;height:38px;gap:8px;padding:0 10px 0 12px;border-color:var(--oa-page-border-strong,var(--oa-page-border));border-radius:9px}
.oa-search.oa-gallery-search input{font-size:14px}
.oa-gallery-add,.oa-gallery-refresh{display:inline-flex;flex:none;align-items:center;gap:6px;height:36px;padding:0 14px;border:0;border-radius:9px;background:none;box-shadow:inset 0 0 0 .5px var(--oa-page-border-strong,var(--oa-page-border));color:var(--oa-page-text-primary);font:inherit;font-size:13px;white-space:nowrap;cursor:pointer}
.oa-gallery-refresh{margin-left:auto}
.oa-gallery-refresh:disabled{cursor:default;color:var(--oa-page-text-secondary,var(--oa-page-text-primary))}
.oa-gallery-add:hover,.oa-gallery-refresh:not(:disabled):hover{background:var(--oa-page-hover-bg)}
.oa-gsource-pick:focus-visible,.oa-gallery-refresh:focus-visible,.oa-gallery-add:focus-visible,.oa-gcat:focus-visible,.oa-gcard-open:focus-visible,.oa-gshow-step:focus-visible,.oa-gshow-thumb:focus-visible,.oa-gdetail-close:focus-visible,.oa-glink:focus-visible{outline:var(--oa-page-focus-ring-width,2px) solid var(--oa-page-focus-ring-color,var(--oa-page-accent));outline-offset:2px}
.oa-gcard-open:focus-visible{outline-offset:-2px}
.oa-gsource-pick{display:inline-flex;flex:0 1 auto;align-items:center;gap:6px;min-width:0;max-width:240px;height:38px;padding:0 10px 0 12px;border:1px solid var(--oa-page-border-strong,var(--oa-page-border));border-radius:9px;background:var(--oa-page-bg);color:var(--oa-page-text-primary);font:inherit;font-size:14px;cursor:pointer}
.oa-gsource-pick:hover,.oa-gsource-pick[aria-expanded=true]{background:var(--oa-page-hover-bg)}
.oa-gsource-pick>svg{flex:none;color:var(--oa-page-text-tertiary)}
.oa-gsource-pick-name{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.oa-gproblem{flex:none;width:7px;height:7px;border-radius:50%;background:var(--oa-page-danger)}
.oa-gsources{width:max-content;min-width:220px;max-width:min(320px,calc(100vw - 32px));max-height:min(420px,calc(100vh - 32px));overflow-y:auto}
.oa-gsources-label{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis}
.oa-gsources-tick{display:inline-flex;flex:none;width:16px}
.oa-gsources .oa-spinner{flex:none;width:10px;height:10px;border-width:1.2px}
.oa-grecent h2,.oa-gallery-head h2{flex:none;margin:0;font-size:15px;font-weight:600;line-height:22px}
.oa-grecent{display:flex;flex-direction:column;gap:12px;min-width:0;margin-top:6px}
.oa-grecent>ul{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px 16px;margin:0;padding:0;list-style:none}
.oa-grecent-item{display:flex;align-items:center;gap:14px;min-width:0;padding:12px;border-radius:12px;box-shadow:inset 0 0 0 .5px var(--oa-page-border-strong,var(--oa-page-border))}
.oa-grecent-pic{display:flex;flex:none;align-items:center;justify-content:center;width:76px;height:52px;border-radius:7px;overflow:hidden;background:var(--oa-page-hover-bg)}
.oa-grecent-text{display:flex;flex:1 1 auto;flex-direction:column;gap:2px;min-width:0}
.oa-grecent-name{font-size:14px;font-weight:600;line-height:20px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.oa-grecent-line{color:var(--oa-page-text-secondary);font-size:12px;line-height:18px;overflow-wrap:anywhere}
.oa-grecent-item>.oa-btn{flex:none;font-size:13px}
.oa-gallery-head{display:flex;flex-wrap:wrap;align-items:center;gap:10px 20px;min-width:0;margin-top:6px}
.oa-gallery-cats{display:flex;flex-wrap:wrap;gap:6px;min-width:0}
.oa-gcat{flex:none;padding:5px 12px;border:0;border-radius:999px;background:var(--oa-page-hover-bg);color:var(--oa-page-text-primary);font:inherit;font-size:13px;line-height:18px;white-space:nowrap;cursor:pointer}
.oa-gcat:hover{box-shadow:inset 0 0 0 .5px var(--oa-page-border-strong,var(--oa-page-border))}
.oa-gcat[aria-pressed=true]{background:var(--oa-page-text-primary);box-shadow:none;color:var(--oa-page-bg)}
.oa-gsource{display:flex;flex-direction:column;gap:6px;padding:12px 14px;border-radius:12px;background:var(--oa-page-hover-bg);font-size:13px;line-height:20px}
.oa-gsource h3{margin:0;font-size:14px;font-weight:600;overflow-wrap:anywhere}
.oa-gsource-line,.oa-gsource-about{display:flex;flex-wrap:wrap;align-items:center;gap:4px 8px;margin:0;color:var(--oa-page-text-secondary);overflow-wrap:anywhere}
.oa-gsource-about{display:block;white-space:pre-wrap}
.oa-gsource-from{color:var(--oa-page-text-tertiary);overflow-wrap:anywhere}
.oa-gsource-problem{display:flex;flex-wrap:wrap;align-items:center;gap:8px 12px}
.oa-gsource-problem .oa-set-note{flex:1 1 240px;margin:0}
.oa-gsource-notes summary{color:var(--oa-page-text-tertiary);font-size:12px;cursor:pointer}
.oa-gsource-notes ul{margin:4px 0 0;padding-left:18px;color:var(--oa-page-text-secondary);font-size:12px;line-height:18px}
.oa-gsource-notes li{overflow-wrap:anywhere}
.oa-gallery-status{margin:0;color:var(--oa-page-text-tertiary);font-size:13px}
.oa-gallery-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(240px,100%),1fr));gap:20px;margin:0;padding:0;list-style:none}
.oa-gcard{position:relative;display:flex;flex-direction:column;min-width:0;border-radius:12px;overflow:hidden;background:var(--oa-page-bg);box-shadow:inset 0 0 0 .5px var(--oa-page-border);transition:box-shadow .15s}
.oa-gcard:hover{box-shadow:inset 0 0 0 .5px var(--oa-page-border-strong,var(--oa-page-border)),0 6px 20px rgba(0,0,0,.06)}
.oa-gcard-open{display:flex;flex:1 1 auto;flex-direction:column;width:100%;min-width:0;padding:0;border:0;border-radius:12px;background:none;color:inherit;font:inherit;text-align:left;cursor:pointer}
.oa-gcard-pic{position:relative;display:flex;align-items:center;justify-content:center;aspect-ratio:16/9;overflow:hidden;background:var(--oa-page-hover-bg);box-shadow:inset 0 -.5px 0 var(--oa-page-border)}
.oa-gcard-page{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;object-position:top center}
.oa-gcard-marks{position:absolute;right:8px;bottom:8px;left:8px;display:flex;gap:3px;filter:drop-shadow(0 0 2px rgba(0,0,0,.45))}
.oa-gcard-marks>span{flex:1 1 0;height:3px;border-radius:2px;background:rgba(255,255,255,.5)}
.oa-gcard-marks>span[data-on=true]{background:#fff}
.oa-gcard-acts{position:absolute;top:8px;right:8px;left:8px;display:flex;flex-wrap:wrap;justify-content:flex-end;gap:6px;opacity:0;pointer-events:none;transition:opacity .12s}
.oa-gcard:hover .oa-gcard-acts,.oa-gcard:focus-within .oa-gcard-acts{opacity:1}
.oa-gcard-act{display:inline-flex;align-items:center;gap:5px;height:28px;padding:0 10px 0 8px;border:0;border-radius:8px;background:color-mix(in srgb,var(--oa-page-bg) 94%,transparent);box-shadow:0 0 0 .5px var(--oa-page-border-strong,var(--oa-page-border)),0 2px 8px rgba(0,0,0,.14);color:var(--oa-page-text-primary);font:inherit;font-size:12px;line-height:16px;white-space:nowrap;cursor:pointer}
.oa-gcard:hover .oa-gcard-act,.oa-gcard:focus-within .oa-gcard-act{pointer-events:auto}
.oa-gcard-act:hover,.oa-gcard-act[data-copied=true]{background:var(--oa-page-bg);color:var(--oa-page-accent)}
@media (hover:none){.oa-gcard-acts{opacity:1}.oa-gcard-act{width:32px;height:32px;justify-content:center;padding:0;pointer-events:auto}.oa-gcard-act .oa-btn-text{display:none}}
.oa-gcard-img{width:100%;height:100%;object-fit:cover;object-position:top center}
.oa-gcard-art{display:flex;align-items:center;justify-content:center;width:100%;height:100%;background:var(--oa-wash,var(--oa-page-hover-bg));color:var(--oa-ink,var(--oa-page-text-tertiary))}
.oa-gcard-body{display:flex;flex:1 1 auto;flex-direction:column;gap:6px;min-width:0;padding:12px 14px 14px}
.oa-gcard-title{display:flex;align-items:flex-start;gap:6px;min-width:0}
.oa-gcard-title>.oa-gofficial{margin-top:2px}
.oa-gcard-name{min-width:0;font-size:15px;font-weight:600;line-height:22px;overflow-wrap:anywhere}
.oa-gcard-about{display:flex;flex:1 1 auto;flex-direction:column;gap:6px;min-width:0}
.oa-gcard-line{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:4;overflow:hidden;color:var(--oa-page-text-primary);font-size:13px;line-height:20px;overflow-wrap:anywhere}
.oa-gcard-facts{display:grid;grid-template-columns:max-content minmax(0,1fr);gap:4px 10px;font-size:13px;line-height:20px}
.oa-gcard-fact{color:var(--oa-page-text-secondary)}
.oa-gcard-takes{overflow-wrap:anywhere}
.oa-gcard-foot{display:flex;flex-wrap:wrap;align-items:center;gap:6px 8px;min-width:0;margin-top:auto;padding-top:6px;color:var(--oa-page-text-secondary);font-size:12px;line-height:18px}
.oa-gcard-foot>.oa-ginstalls{margin-left:auto}
.oa-gcard-from{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.oa-gcard-state{flex:none;color:var(--oa-set-success)}
.oa-gcard-state[data-state=update]{color:var(--oa-page-accent)}
.oa-gcard-state[data-state=blocked]{color:var(--oa-page-text-tertiary)}
.oa-gcard-state[data-state=clash]{color:var(--oa-set-warning)}
.oa-ginstalls{flex:none;color:var(--oa-page-text-tertiary);font-size:12px;font-weight:400;line-height:16px;font-variant-numeric:tabular-nums;white-space:nowrap}
.oa-gofficial{display:inline-flex;flex:none;align-items:center;gap:3px;padding:1px 7px 1px 5px;border-radius:999px;background:color-mix(in srgb,var(--oa-page-accent) 10%,transparent);color:var(--oa-page-accent);font-size:11px;font-weight:600;line-height:16px;white-space:nowrap}
.oa-gtypes{display:inline-flex;flex-wrap:wrap;align-items:center;gap:4px;min-width:0}
.oa-gtype{display:inline-flex;flex:none;align-items:center;gap:4px;padding:1px 8px 1px 6px;border-radius:999px;background:color-mix(in srgb,var(--oa-wash) 72%,var(--oa-page-bg));color:var(--oa-ink);font-size:11px;font-weight:600;line-height:16px;white-space:nowrap}
:where(.oa-page)[data-theme=dark] .oa-gtype{background:color-mix(in srgb,var(--oa-ink) 40%,var(--oa-page-bg));color:var(--oa-wash)}
.oa-glicense{flex:none;white-space:nowrap}
.oa-glicense[data-pending=true]{color:var(--oa-set-warning)}
.oa-gcover{position:relative;display:flex;align-items:center;justify-content:center;width:100%;height:100%;overflow:hidden}
.oa-gtags{display:flex;flex-direction:column;gap:6px;margin-top:6px;color:var(--oa-page-text-secondary);font-size:12px;line-height:18px}
.oa-gtags-row,.oa-gtags-more{display:flex;flex-wrap:wrap;align-items:center;gap:4px 6px}
.oa-gtags-more:empty{display:none}
.oa-gtags-more>span+span::before{content:'·';margin-right:6px;color:var(--oa-page-text-tertiary)}
.oa-gtags .oa-ginstalls{color:inherit;font-size:inherit;line-height:inherit}
.oa-glink{display:inline;padding:0;border:0;background:none;color:var(--oa-page-accent);font:inherit;cursor:pointer}
.oa-glink:hover{text-decoration:underline;text-underline-offset:3px}
.oa-shelf{margin:4px 0 32px;padding:16px 18px 18px;border-radius:16px;background:color-mix(in srgb,var(--oa-page-text-primary) 3.5%,var(--oa-page-bg))}
.oa-shelf-head{display:flex;flex-wrap:wrap;align-items:center;gap:6px 12px;margin-bottom:10px}
.oa-shelf-head h2{margin:0;font-size:17px;font-weight:600;line-height:24px}
.oa-shelf-count{color:var(--oa-page-text-secondary);font-size:13px;line-height:20px}
.oa-shelf-nav{display:flex;align-items:center;gap:6px;margin-left:auto}
.oa-shelf-nav .oa-glink{margin-left:6px;font-size:13px}
.oa-shelf-arrow{display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;padding:0;border:0;border-radius:8px;background:var(--oa-page-bg);box-shadow:inset 0 0 0 .5px var(--oa-page-border-strong,var(--oa-page-border));color:var(--oa-page-text-primary);cursor:pointer}
.oa-shelf-arrow:hover:not(:disabled){background:var(--oa-page-hover-bg)}
.oa-shelf-arrow:disabled{color:var(--oa-page-text-caption);opacity:.6;cursor:default}
.oa-shelf-scroll{margin:-6px 0;padding:6px 0;overflow-x:auto;overflow-y:hidden;overscroll-behavior-x:contain;scroll-snap-type:x mandatory;scrollbar-width:none}
.oa-shelf-scroll::-webkit-scrollbar{display:none}
.oa-shelf-scroll[data-more-end=true]{-webkit-mask-image:linear-gradient(to right,#000 calc(100% - 48px),transparent);mask-image:linear-gradient(to right,#000 calc(100% - 48px),transparent)}
.oa-shelf-scroll[data-more-start=true]{-webkit-mask-image:linear-gradient(to right,transparent,#000 48px);mask-image:linear-gradient(to right,transparent,#000 48px)}
.oa-shelf-scroll[data-more-start=true][data-more-end=true]{-webkit-mask-image:linear-gradient(to right,transparent,#000 48px,#000 calc(100% - 48px),transparent);mask-image:linear-gradient(to right,transparent,#000 48px,#000 calc(100% - 48px),transparent)}
.oa-shelf-row{display:flex;gap:12px;margin:0;padding:0;list-style:none}
.oa-shelf-row>li{flex:0 0 calc((100% - (var(--oa-shelf-cols,4) - 1) * 12px) / var(--oa-shelf-cols,4));min-width:0;scroll-snap-align:start}
.oa-shelf-card{position:relative;display:flex;border-radius:12px;background:var(--oa-page-bg);box-shadow:inset 0 0 0 .5px var(--oa-page-border);transition:box-shadow .15s}
.oa-shelf-card:hover{box-shadow:inset 0 0 0 .5px var(--oa-page-border-strong,var(--oa-page-border)),0 4px 14px rgba(0,0,0,.06)}
.oa-shelf-card[data-after=true]::before{content:'';position:absolute;top:10px;bottom:10px;left:-6.5px;width:1px;background:var(--oa-page-border-strong,var(--oa-page-border))}
.oa-shelf-open{display:flex;flex:1 1 auto;align-items:center;gap:12px;min-width:0;padding:12px;border:0;border-radius:12px;background:none;color:inherit;font:inherit;text-align:left;cursor:pointer}
.oa-shelf-card[data-use=true] .oa-shelf-open{padding-right:76px}
.oa-shelf-pic{flex:none;display:flex;width:44px;height:44px;border-radius:11px;overflow:hidden;background:var(--oa-page-hover-bg)}
.oa-shelf-img{width:100%;height:100%;object-fit:cover}
.oa-shelf-art{display:flex;align-items:center;justify-content:center;width:100%;height:100%;background:var(--oa-wash,var(--oa-page-hover-bg));color:var(--oa-ink,var(--oa-page-text-tertiary))}
:where(.oa-page)[data-theme=dark] .oa-shelf-art{background:color-mix(in srgb,var(--oa-ink,#888) 36%,var(--oa-page-bg));color:var(--oa-wash,var(--oa-page-text-secondary))}
.oa-shelf-text{display:flex;flex:1 1 auto;flex-direction:column;gap:1px;min-width:0}
.oa-shelf-name{display:flex;min-width:0}
.oa-shelf-name .oa-gcard-name{font-size:14px;line-height:20px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.oa-shelf-card .oa-gofficial{padding:0 6px 0 4px;font-size:10px;line-height:15px}
.oa-shelf-line{overflow:hidden;color:var(--oa-page-text-secondary);font-size:12px;line-height:17px;text-overflow:ellipsis;white-space:nowrap}
.oa-shelf-meta{display:flex;align-items:center;gap:6px;min-width:0;margin-top:2px}
.oa-shelf-card[data-use=true] .oa-shelf-meta{margin-right:-64px}
.oa-shelf-meta[data-counted=true]{flex-wrap:wrap;height:17px;overflow:hidden}
.oa-shelf-meta .oa-ginstalls{line-height:17px}
.oa-shelf-state{display:flex;align-items:center;gap:3px;min-width:0;overflow:hidden;color:var(--oa-page-text-tertiary);font-size:12px;line-height:17px;text-overflow:ellipsis;white-space:nowrap}
.oa-shelf-state[data-state=installed]{color:var(--oa-set-success)}
.oa-shelf-state[data-state=update]{color:var(--oa-page-accent)}
.oa-shelf-state>svg{flex:none}
.oa-shelf-state-text{min-width:0;overflow:hidden;text-overflow:ellipsis}
.oa-shelf-use{position:absolute;top:calc(50% - 8px);right:12px;height:28px;padding:0 12px;border:0;border-radius:8px;background:var(--oa-page-bg);box-shadow:inset 0 0 0 .5px var(--oa-page-border-strong,var(--oa-page-border));color:var(--oa-page-text-primary);font:inherit;font-size:13px;cursor:pointer;transform:translateY(-50%)}
.oa-shelf-card:hover .oa-shelf-use,.oa-shelf-card:focus-within .oa-shelf-use{background:var(--oa-page-accent);box-shadow:none;color:#fff}
.oa-shelf-end button{display:flex;align-items:center;justify-content:center;gap:8px;width:100%;height:100%;min-height:68px;padding:0 12px;border:1px dashed var(--oa-page-border-strong,var(--oa-page-border));border-radius:12px;background:none;color:var(--oa-page-text-secondary);font:inherit;font-size:13px;cursor:pointer}
.oa-shelf-end button:hover{background:var(--oa-page-hover-bg);color:var(--oa-page-text-primary)}
.oa-shelf-open:focus-visible{outline:var(--oa-page-focus-ring-width,2px) solid var(--oa-page-focus-ring-color,var(--oa-page-accent));outline-offset:-2px}
.oa-shelf-use:focus-visible,.oa-shelf-arrow:focus-visible,.oa-shelf-end button:focus-visible{outline:var(--oa-page-focus-ring-width,2px) solid var(--oa-page-focus-ring-color,var(--oa-page-accent));outline-offset:2px}
.oa-gmake{display:flex;flex-direction:column;align-items:flex-start;justify-content:center;gap:8px;min-width:0;padding:24px;border:1px dashed var(--oa-page-border-strong,var(--oa-page-border));border-radius:12px;font-size:13px;line-height:20px}
.oa-gmake strong{font-size:15px;font-weight:600;line-height:22px}
.oa-gmake p{margin:0;color:var(--oa-page-text-secondary)}
.oa-gmake .oa-btn{margin-top:8px;font-size:13px}
.oa-gallery-empty{margin:8px 0;color:var(--oa-page-text-tertiary);font-size:13px}
.oa-gallery-foot{display:flex;flex-direction:column;gap:10px;margin-top:18px;padding-top:18px;border-top:.5px solid var(--oa-page-border)}
.oa-gallery-foot-head{display:flex;flex-wrap:wrap;align-items:baseline;justify-content:space-between;gap:8px}
.oa-gallery-foot-head h2{margin:0;font-size:15px;font-weight:600;line-height:22px}
.oa-gallery-foot-head .oa-glink,.oa-gallery-foot-add .oa-glink{font-size:13px}
.oa-gallery-foot-links{display:inline-flex;flex-wrap:wrap;gap:4px 16px}
.oa-gallery-foot-add .oa-glink{display:inline-flex;align-items:center;gap:6px}
.oa-gmarkets{display:flex;flex-direction:column;margin:0;padding:0;list-style:none;border-radius:10px;box-shadow:inset 0 0 0 .5px var(--oa-page-border)}
.oa-gmarket{display:flex;flex-wrap:wrap;align-items:center;gap:8px 16px;padding:12px 16px;border-top:.5px solid var(--oa-page-border)}
.oa-gmarket:first-child{border-top:0}
.oa-gmarket-text{display:flex;flex:1 1 300px;flex-direction:column;gap:2px;min-width:0}
.oa-gmarket-name{display:flex;flex-wrap:wrap;align-items:center;gap:4px 8px;min-width:0;font-size:14px;font-weight:600;line-height:20px}
.oa-gmarket-title{min-width:0;overflow-wrap:anywhere}
.oa-gmarket-line{color:var(--oa-page-text-secondary);font-size:12px;line-height:16px;overflow-wrap:anywhere}
.oa-gmarket-line[data-tone=danger]{color:var(--oa-page-danger)}
.oa-gmarket-actions{display:flex;flex:none;gap:8px}
.oa-gmarket-actions .oa-set-btn{height:30px;padding:0 12px}
.oa-gthird{display:inline-flex;flex:none;align-items:center;padding:1px 7px;border-radius:999px;background:var(--oa-page-hover-bg);color:var(--oa-page-text-secondary);font-size:11px;font-weight:500;line-height:16px;white-space:nowrap}
.oa-dialog[data-wide=true].oa-gadd-dialog{position:relative;width:min(580px,100%);padding:0;overflow:hidden}
.oa-gadd-top{display:flex;flex:none;flex-direction:column;gap:4px;padding:22px 60px 6px 24px}
.oa-dialog .oa-gadd-top h2{margin:0;font-size:17px;line-height:24px}
.oa-dialog .oa-gadd-top p{font-size:13px;line-height:19px}
.oa-gadd-top .oa-gdetail-close{top:16px;right:16px}
.oa-gadd-body{display:flex;flex:1 1 auto;flex-direction:column;gap:18px;min-height:0;overflow-y:auto;padding:14px 24px 8px}
.oa-gadd-field{display:flex;flex-direction:column;gap:6px}
.oa-gadd-label{font-size:13px;font-weight:600;line-height:18px}
.oa-gadd-row{display:flex;gap:8px}
.oa-dialog .oa-gadd-row input{flex:1 1 auto;min-width:0;height:38px;border-radius:8px;font-size:14px}
.oa-gadd-row .oa-btn{flex:none;height:38px;background:none;box-shadow:inset 0 0 0 .5px var(--oa-page-border-strong,var(--oa-page-border));font-size:13px;font-weight:400}
.oa-gadd-row .oa-btn:hover:not(:disabled){background:var(--oa-page-hover-bg)}
.oa-gadd-row .oa-btn:disabled{color:var(--oa-page-text-caption);cursor:default}
.oa-dialog .oa-gadd-hint{color:var(--oa-page-text-secondary);font-size:12px;line-height:17px}
.oa-gadd-reading{display:flex;flex-direction:column;gap:6px}
.oa-gadd-reading .oa-set-loading{color:var(--oa-page-text-secondary)}
.oa-dialog .oa-gadd-slow{display:flex;flex-wrap:wrap;align-items:baseline;gap:4px 10px;font-size:12px;line-height:17px}
.oa-gadd-alert{display:flex;align-items:flex-start;gap:10px;padding:12px 14px;border-radius:10px;background:color-mix(in srgb,var(--oa-page-danger) 8%,transparent);color:color-mix(in srgb,var(--oa-page-danger) 78%,var(--oa-page-text-primary));font-size:13px;line-height:19px;overflow-wrap:anywhere}
.oa-gadd-alert>svg{flex:none;margin-top:2px}
.oa-gadd-alert[data-tone=neutral]{background:var(--oa-page-hover-bg);color:var(--oa-page-text-primary)}
.oa-gadd-alert[data-tone=info]{align-items:center;justify-content:space-between;background:color-mix(in srgb,var(--oa-page-accent) 9%,transparent);color:color-mix(in srgb,var(--oa-page-accent) 72%,var(--oa-page-text-primary))}
.oa-gadd-alert-text{display:flex;flex:1 1 auto;flex-direction:column;gap:4px;min-width:0}
.oa-gadd-alert b{font-weight:600}
.oa-gadd-alert .oa-glink{flex:none;color:inherit;text-decoration:underline;text-underline-offset:3px}
.oa-gadd-detail{font-size:12px;line-height:17px;opacity:.85}
.oa-gadd-card{display:flex;flex-direction:column;gap:12px;padding:16px;border-radius:12px;box-shadow:inset 0 0 0 .5px var(--oa-page-border-strong,var(--oa-page-border))}
.oa-gadd-head{display:flex;align-items:flex-start;gap:12px}
.oa-gadd-icon{display:flex;flex:none;align-items:center;justify-content:center;width:40px;height:40px;border-radius:10px;background:var(--oa-page-hover-bg);color:var(--oa-page-text-secondary)}
.oa-gadd-titles{display:flex;flex:1 1 auto;flex-direction:column;gap:3px;min-width:0}
.oa-gadd-title{display:flex;flex-wrap:wrap;align-items:center;gap:4px 8px}
.oa-gadd-name{min-width:0;font-size:15px;font-weight:600;line-height:22px;overflow-wrap:anywhere}
.oa-gadd-from{color:var(--oa-page-text-secondary);font-size:12px;line-height:17px;overflow-wrap:anywhere}
.oa-dialog .oa-gadd-about{color:var(--oa-page-text-secondary);font-size:13px;line-height:19px;white-space:pre-wrap}
.oa-gadd-entries{display:flex;flex-direction:column;gap:6px;margin:0;padding:0;list-style:none;font-size:13px;line-height:18px}
.oa-gadd-entries>li{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:2px 12px;padding:8px 10px;border-radius:8px;background:var(--oa-page-hover-bg)}
.oa-gadd-entry-name{min-width:0;overflow-wrap:anywhere}
.oa-gadd-entry-meta{color:var(--oa-page-text-secondary);overflow-wrap:anywhere}
.oa-gadd-entries>li.oa-gadd-more{padding:0 10px;background:none;color:var(--oa-page-text-tertiary)}
.oa-gadd-naming{display:flex;flex-wrap:wrap;align-items:center;gap:6px 10px}
.oa-gadd-naming label{flex:none;color:var(--oa-page-text-secondary);font-size:13px}
.oa-dialog .oa-gadd-naming input{flex:1 1 160px;width:auto;min-width:0;height:32px;padding:0 10px;border-radius:7px;font-size:13px}
.oa-dialog .oa-gadd-note{color:var(--oa-page-text-secondary);font-size:13px;line-height:19px}
.oa-dialog .oa-gadd-note[data-tone=danger]{color:var(--oa-page-danger)}
.oa-dialog .oa-gadd-note[data-tone=warning]{color:var(--oa-set-warning)}
.oa-gadd-warn{display:flex;align-items:flex-start;gap:10px;padding:12px 14px;border-radius:10px;background:color-mix(in srgb,var(--oa-set-warning) 12%,transparent);color:var(--oa-page-text-primary);font-size:13px;line-height:19px}
.oa-gadd-warn>svg{flex:none;margin-top:2px;color:var(--oa-set-warning)}
.oa-gadd-foot{display:flex;flex:none;flex-wrap:wrap;justify-content:flex-end;gap:10px;margin-top:10px;padding:16px 24px 20px;border-top:.5px solid var(--oa-page-border)}
.oa-gadd-foot .oa-btn{height:38px;padding:0 16px;font-size:14px}
.oa-gadd-foot .oa-btn[data-primary=true]{padding:0 18px;font-weight:600}
.oa-dialog[data-wide=true]>.oa-gdetail{flex:1 1 auto;min-height:0;overflow-y:auto;margin:0 -20px;padding:2px 20px}
.oa-gdetail{display:flex;flex-direction:column;gap:12px;min-width:0}
.oa-gdetail h2{margin:0}
.oa-dialog[data-wide=true].oa-gdetail-dialog{position:relative;container:oa-gdetail/inline-size;width:min(1080px,100%);max-height:min(800px,calc(100vh - 48px));padding:0;overflow:hidden}
.oa-dialog[data-wide=true].oa-gdetail-dialog>.oa-gdetail{gap:0;margin:0;padding:0}
.oa-gdetail-close{position:absolute;top:14px;right:14px;z-index:2;display:flex;align-items:center;justify-content:center;width:32px;height:32px;padding:0;border:0;border-radius:8px;background:none;color:var(--oa-page-text-secondary);cursor:pointer}
.oa-gdetail-close:hover{background:var(--oa-page-hover-bg);color:var(--oa-page-text-primary)}
.oa-gdetail-side,.oa-gdetail-main{display:contents}
.oa-gdetail-media{flex:none;min-width:0;padding:20px;background:var(--oa-page-hover-bg)}
.oa-gdetail-media .oa-gshow-frame{height:min(340px,42vh)}
.oa-gdetail-info{order:1;display:flex;flex:none;flex-direction:column;gap:22px;min-width:0;padding:24px 24px 20px}
.oa-gdetail-side>.oa-gfacts{order:2;margin:0 24px 24px}
.oa-gdetail-top{display:flex;flex-direction:column;gap:8px}
@container oa-gdetail (min-width:820px){
.oa-gdetail-dialog:not([data-panel=true])>.oa-gdetail{flex-direction:row;overflow:hidden}
.oa-gdetail-side{display:flex;flex:0 0 46%;flex-direction:column;gap:20px;box-sizing:border-box;min-width:0;padding:28px;overflow-y:auto;background:var(--oa-page-hover-bg)}
.oa-gdetail-side>*{flex:none}
.oa-gdetail-side>.oa-gdetail-media{padding:0;background:none}
.oa-gdetail-side .oa-gshow-frame{height:auto;aspect-ratio:16/9}
.oa-gdetail-side>.oa-gfacts{margin:0}
.oa-gdetail-main{display:block;flex:1 1 0;min-width:0;overflow-y:auto}
.oa-gdetail-info{min-height:100%;box-sizing:border-box;padding:32px 32px 28px}
.oa-gdetail-top{position:sticky;top:0;z-index:1;margin:-20px -32px -10px;padding:20px 32px 10px;background:var(--oa-page-bg)}
}
.oa-gdetail-head{display:flex;flex-wrap:wrap;align-items:flex-start;justify-content:space-between;gap:8px 12px;padding-right:24px}
.oa-gdetail-tags{display:flex;flex-wrap:wrap;align-items:center;gap:6px 8px;color:var(--oa-page-text-secondary);font-size:13px;line-height:18px}
.oa-gdetail-tags .oa-gtype{padding:2px 9px 2px 7px;font-size:12px}
.oa-gdetail-tags .oa-ginstalls{color:inherit;font-size:inherit;line-height:inherit}
.oa-gdetail-do{display:flex;flex:none;flex-wrap:wrap;justify-content:flex-end;gap:8px;max-width:100%;margin-left:auto}
.oa-gdetail-do .oa-btn{height:32px;white-space:nowrap}
.oa-gdetail-do .oa-btn[data-state=working]{cursor:progress}
.oa-dialog .oa-gdetail-head h2{flex:1 1 160px;min-width:0;margin:0;font-size:24px;font-weight:700;line-height:32px}
.oa-gdetail-tags .oa-gofficial{padding:2px 8px 2px 6px;font-size:12px}
.oa-gdetail .oa-set-tag[data-tone=success]{background:color-mix(in srgb,var(--oa-set-success) 12%,transparent);color:var(--oa-set-success)}
.oa-dialog .oa-gdetail-text{color:var(--oa-page-text-primary);font-size:14px;line-height:22px;white-space:pre-wrap}
.oa-gdetail-part{display:flex;flex-direction:column;gap:8px;min-width:0}
.oa-gdetail-part h3{margin:0;color:var(--oa-page-text-primary);font-size:14px;font-weight:600;line-height:20px}
.oa-grows{display:flex;flex-direction:column;margin:0;padding:0;border-top:1px solid var(--oa-page-border);list-style:none;font-size:13px;line-height:19px}
.oa-grows>li{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:4px 12px;padding:9px 0;border-bottom:1px solid var(--oa-page-border);overflow-wrap:anywhere}
.oa-gasks>li{flex-direction:column;align-items:stretch;justify-content:flex-start}
.oa-gask-head{display:flex;flex-wrap:wrap;align-items:baseline;gap:2px 8px}
.oa-gask-head b{font-weight:600}
.oa-gask-required{color:var(--oa-page-accent);font-size:12px;line-height:17px}
.oa-gask-kind{margin-left:auto;color:var(--oa-page-text-tertiary);font-size:12px;line-height:17px}
.oa-gask-about{color:var(--oa-page-text-secondary)}
.oa-gask-options{display:flex;flex-wrap:wrap;gap:4px 6px;margin-top:2px}
.oa-gask-options>span{padding:1px 8px;border-radius:6px;background:var(--oa-page-hover-bg);color:var(--oa-page-text-secondary);font-size:12px;line-height:18px}
.oa-gask-options>span[data-chosen=true]{color:var(--oa-page-text-primary)}
.oa-gask-options small{color:var(--oa-page-text-tertiary);font-size:11px}
.oa-gfacts{display:flex;flex-direction:column;margin:0;font-size:13px;line-height:19px}
.oa-gfacts>div{display:grid;grid-template-columns:minmax(64px,max-content) minmax(0,1fr);gap:12px;padding:8px 0;border-top:1px solid var(--oa-page-border)}
.oa-gfacts>div>dt{width:72px;color:var(--oa-page-text-secondary)}
.oa-gfacts dd{margin:0;min-width:0;color:var(--oa-page-text-primary);overflow-wrap:anywhere}
.oa-gfacts-more{color:var(--oa-page-text-secondary)}
.oa-gfacts-note{display:block;margin-top:2px;color:var(--oa-page-text-secondary);font-size:12px;line-height:17px}
.oa-gfacts [data-pending=true]{color:var(--oa-set-warning)}
.oa-gdetail-box{display:flex;flex-direction:column;gap:10px;margin:0;padding:14px 16px;border-radius:10px;background:var(--oa-page-hover-bg);list-style:none}
.oa-gdetail-box li{display:flex;align-items:flex-start;gap:10px;font-size:13px;line-height:18px;overflow-wrap:anywhere}
.oa-gdetail-box li>svg{flex:none;margin-top:1px;color:var(--oa-page-text-secondary)}
.oa-gdetail-box li[data-tone=safe]>svg{color:var(--oa-set-success)}
.oa-gdetail-skill-row{display:flex;flex-wrap:wrap;align-items:center;gap:0 4px}
.oa-gdetail-skill-row .oa-set-loading{margin:0 0 0 6px;font-size:12px}
.oa-gdetail-said{display:flex;flex-direction:column;gap:6px;min-width:0}
.oa-gdetail-said code{padding:6px 8px;border-radius:6px;background:var(--oa-page-bg);font-size:12px;line-height:17px;white-space:pre-wrap;overflow-wrap:anywhere}
.oa-gdetail-pre{max-height:320px;margin:0}
.oa-gdetail-as{display:flex;flex-direction:column;gap:8px}
.oa-gdetail-foot{display:flex;flex-direction:column;align-items:flex-start;gap:8px;margin-top:auto}
.oa-gdetail-foot:empty{display:none}
.oa-dialog .oa-gdetail-note{color:var(--oa-page-text-secondary);font-size:12px;line-height:17px}
.oa-gshow{display:flex;flex-direction:column;gap:14px}
.oa-gshow-frame{position:relative;display:flex;align-items:center;justify-content:center;height:min(520px,56vh);overflow:hidden}
.oa-gshow-img{width:100%;height:100%;object-fit:contain}
.oa-gshow-empty{width:100%;height:100%}
.oa-gshow-step{position:absolute;top:50%;display:flex;align-items:center;justify-content:center;width:36px;height:36px;padding:0;border:0;border-radius:50%;background:var(--oa-page-bg);box-shadow:inset 0 0 0 .5px var(--oa-page-border-strong,var(--oa-page-border));color:var(--oa-page-text-primary);cursor:pointer;transform:translateY(-50%)}
.oa-gshow-step[data-side=prev]{left:0}
.oa-gshow-step[data-side=next]{right:0}
.oa-gshow-step:hover{background:var(--oa-page-hover-bg)}
.oa-gshow-strip{position:relative;display:flex;gap:8px;margin:0 auto;max-width:100%;padding:3px;overflow-x:auto;scrollbar-width:none}
.oa-gshow-strip::-webkit-scrollbar{display:none}
.oa-gshow-thumb{flex:none;width:80px;height:46px;padding:0;border:1px solid var(--oa-page-border);border-radius:5px;overflow:hidden;background:none;cursor:pointer}
.oa-gshow-thumb[aria-current=true]{border:2px solid var(--oa-page-accent)}
.oa-gshow-thumb-img{display:block;width:100%;height:100%;object-fit:cover;object-position:top center}
.oa-dialog .oa-gcounted{display:flex;align-items:flex-start;gap:6px;margin:0;color:var(--oa-page-text-secondary);font-size:12px;line-height:17px;overflow-wrap:anywhere}
.oa-gcounted>svg{flex:none;margin-top:2px}
.oa-gcounted .oa-glink:not(:hover){text-decoration:none}
.oa-gconfirm{display:flex;flex-direction:column;gap:12px;min-width:0}
.oa-dialog .oa-gconfirm h2{margin:0}
.oa-dialog .oa-gconfirm-from{font-size:13px;line-height:19px}
.oa-gconfirm-from b{color:var(--oa-page-text-primary);font-weight:600}
.oa-gconfirm-warn{display:flex;align-items:flex-start;gap:10px;padding:10px 12px;border-radius:10px;background:color-mix(in srgb,var(--oa-set-warning) 12%,transparent);color:var(--oa-page-text-primary);font-size:13px;line-height:19px}
.oa-gconfirm-warn>svg{flex:none;margin-top:2px;color:var(--oa-set-warning)}
.oa-gconfirm-facts{display:grid;grid-template-columns:96px minmax(0,1fr);gap:10px 12px;margin:0;font-size:13px;line-height:19px}
.oa-gconfirm-facts dt{color:var(--oa-page-text-secondary)}
.oa-gconfirm-facts dd{margin:0;min-width:0;overflow-wrap:anywhere}
.oa-gconfirm-list{display:flex;flex-direction:column}
.oa-gconfirm-list b{font-weight:600}
.oa-gconfirm-files{display:flex;flex-direction:column;gap:2px}
.oa-gconfirm-verified{display:inline-flex;align-items:center;gap:4px;color:var(--oa-set-success)}
.oa-gconfirm-unverified{color:var(--oa-page-text-tertiary)}
.oa-gconfirm-skill summary{color:var(--oa-page-text-secondary);font-size:13px;cursor:pointer}
.oa-gconfirm-skill pre{max-height:240px;margin-top:8px}
.oa-dialog[data-wide=true]>.oa-gconfirm{flex:1 1 auto;min-height:0;overflow-y:auto;margin:0 -20px;padding:2px 20px}
.oa-set-changes{display:flex;flex-direction:column;gap:6px;padding:10px 12px;border-radius:10px;box-shadow:inset 0 0 0 .5px var(--oa-page-border)}
.oa-set-diff>span{display:block}
.oa-set-diff>span[data-line=added]{color:var(--oa-set-success)}
.oa-set-diff>span[data-line=removed]{color:var(--oa-page-danger)}
.oa-dialog[data-wide=true].oa-glook-dialog{width:min(1320px,100%);height:calc(100vh - 48px);max-height:900px;padding:0;overflow:hidden}
.oa-dialog.oa-glook-dialog[data-panel=true]{width:100%;height:100%;max-height:none;border-radius:0}
.oa-glook{display:flex;flex-direction:column;height:100%;min-height:0}
.oa-glook-top{display:flex;flex:none;align-items:center;gap:12px 20px;padding:14px 16px 14px 20px;border-bottom:.5px solid var(--oa-page-border)}
.oa-glook-text{flex:1 1 auto;min-width:0}
.oa-glook-title{display:flex;align-items:center;gap:8px;min-width:0}
.oa-glook-title .oa-gtypes{flex:none}
.oa-dialog .oa-glook-title h2{margin:0;min-width:0;overflow:hidden;font-size:17px;line-height:24px;text-overflow:ellipsis;white-space:nowrap}
.oa-dialog .oa-glook-text p{overflow:hidden;font-size:13px;line-height:20px;text-overflow:ellipsis;white-space:nowrap}
.oa-glook-do{display:flex;flex:none;align-items:center;gap:8px}
.oa-glook-do .oa-btn{height:32px;white-space:nowrap}
.oa-glook-nav{display:inline-flex;align-items:center;gap:4px;margin-right:8px}
.oa-glook-count{min-width:52px;color:var(--oa-page-text-secondary);font-size:13px;line-height:20px;font-variant-numeric:tabular-nums;text-align:center}
.oa-glook-close{display:flex;align-items:center;justify-content:center;width:32px;height:32px;padding:0;border:0;border-radius:8px;background:none;color:var(--oa-page-text-secondary);cursor:pointer}
.oa-glook-close:hover{background:var(--oa-page-hover-bg);color:var(--oa-page-text-primary)}
.oa-gcard-act:focus-visible,.oa-glook-close:focus-visible{outline:var(--oa-page-focus-ring-width,2px) solid var(--oa-page-focus-ring-color,var(--oa-page-accent));outline-offset:1px}
.oa-glook .oa-gshow{flex:1 1 auto;gap:0;min-height:0;background:var(--oa-page-hover-bg)}
.oa-glook .oa-gshow-frame{flex:1 1 auto;height:auto;min-height:0;padding:20px 68px}
.oa-glook .oa-gshow-img{border-radius:6px}
.oa-glook .oa-gshow-step{width:40px;height:40px}
.oa-glook .oa-gshow-step[data-side=prev]{left:14px}
.oa-glook .oa-gshow-step[data-side=next]{right:14px}
.oa-glook .oa-gshow-strip{flex:none;padding:3px 20px 18px}
.oa-glook .oa-gshow-thumb{width:104px;height:60px}
.oa-glook-dialog[data-panel=true] .oa-glook-top{flex-wrap:wrap;gap:8px;padding:10px 16px 12px}
.oa-glook-dialog[data-panel=true] .oa-glook-do{display:contents}
.oa-glook-dialog[data-panel=true] .oa-glook-close{margin-left:auto}
.oa-glook-dialog[data-panel=true] .oa-glook-text{order:1;flex:1 1 100%}
.oa-glook-dialog[data-panel=true] .oa-glook-title{flex-wrap:wrap;gap:4px 8px}
.oa-glook-dialog[data-panel=true] .oa-glook-do>.oa-btn{order:2;flex:1 1 auto;height:36px}
.oa-glook-dialog[data-panel=true] .oa-gshow-frame{padding:12px 8px}
@media (prefers-reduced-motion:reduce){.oa-gcard,.oa-shelf-card,.oa-gcard-acts{transition:none}}
@media (max-width:720px){.oa-gdetail-media{padding:16px}.oa-gdetail-info{padding:20px}.oa-gdetail-side>.oa-gfacts{margin:0 20px 20px}.oa-gadd-top{padding:18px 52px 4px 18px}.oa-gadd-body{padding:12px 18px 6px}.oa-gadd-foot{padding:14px 18px 16px}.oa-gmarket{padding:12px}}
`;
