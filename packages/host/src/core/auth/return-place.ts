/**
 * Keeping the place an address names through a sign-in.
 *
 * An address may end in a place inside an artifact (`/s/<token>#preview-checkout`, `/a/<id>#page=2`). A browser never
 * sends that part, so the server that writes `return_to` cannot put it there. It does carry it along a redirect whose
 * `Location` has none of its own, so a page the site shows on the way still has it in the address bar: a small script
 * there adds it to every `return_to` of the page marked {@link KEEP_PLACE}. From then on it is part of `return_to`,
 * checked by `safeReturnTo` like the rest.
 *
 * With scripts off, or a place the script leaves out, signing in comes back to the artifact without it.
 */

import { RETURN_TO_MAX } from './flow.ts';

/**
 * Marks a link's `href` or a field's `value` that says where to come back to: in its `return_to` parameter when it has
 * one, else the whole of it. A constant to write inside the tag.
 */
export const KEEP_PLACE = 'data-keep-place';

/**
 * Adds the address bar's fragment to what {@link KEEP_PLACE} marks. Left out: the owner key (`#key=`, on the sign-in
 * page), and anything that would make `safeReturnTo` refuse the whole address (a backslash, too long a value).
 */
export const KEEP_PLACE_SCRIPT =
  "(function(){var p=location.hash;if(p.length<2||/[#&]key=/.test(p)||p.indexOf('\\\\')>=0)return;" +
  `document.querySelectorAll('[${KEEP_PLACE}]').forEach(function(e){` +
  "var n=e.tagName==='INPUT'?'value':'href',v=e.getAttribute(n),u=new URL(v,location.origin),r=u.searchParams.get('return_to');" +
  "if((r===null?v:r).indexOf('#')>=0)return;" +
  "if(r===null)v+=p;else{u.searchParams.set('return_to',r+p);v=u.pathname+u.search;}" +
  `if(v.length<=${RETURN_TO_MAX})e.setAttribute(n,v);});})();`;
