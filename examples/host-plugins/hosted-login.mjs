/**
 * hosted-login: a "Sign in with your company account" button that sends people to your own login page and back, with
 * the site binding the round trip to the browser and your page able to refuse someone in its own words.
 *
 * The round trip:
 * 1. The button opens `loginUrl?return=<the site's callback>&state=<state>`. `state` is the site's: a random value
 *    tied to this browser (`auth.signIn.state: true`), so this plugin keeps no cookie of its own.
 * 2. Once the person signed in, your login page sends the browser to `<the callback>?state=<the same state>&token=<JWT>`,
 *    an HS256 JWT signed with `key`, with `iss` = `issuer`, `sub`, `email`, `name`, a short `exp`, the same `state`
 *    (so a token made for another sign-in is refused), and `status` (`active` or `closed`).
 * 3. The site calls `finish` only when the callback's `state` is the one this browser started with, and once for it. A
 *    closed account is refused with a sentence the person sees, in the language of the site's sign-in page (`language`:
 *    `en` or `zh-CN`); any other problem shows the site's general sign-in error (and is logged).
 *
 * The token is short-lived but this plugin does not record that it was used: the site's single-use `state` is what keeps
 * a callback from being replayed. A login page that cannot carry `state` must make its own tokens single use.
 *
 * With `OA_AUTH=[]` this button is the only way in, and the site's sign-in page goes straight to it.
 */
import { verifyJwt } from '@openartifactsai/host-plugin';

/** The sentence a closed account sees, in the sign-in page's language (a host without `language` is English). */
const CLOSED = {
  en: 'Your company account is closed. Ask your administrator if you need it back.',
  'zh-CN': '你的公司账号已关闭。如需恢复，请联系管理员。',
};

export default {
  id: 'hosted-login',
  apiVersion: 1,
  name: 'Hosted login',
  version: '1.0.0',
  config: {
    loginUrl: { type: 'string', required: true, description: 'Your login page (https).' },
    key: { type: 'secret', required: true, description: 'The HS256 key your login page signs its tokens with.' },
    issuer: { type: 'string', required: true, description: 'The `iss` every token must carry.' },
  },
  validate(c) {
    if (!/^https:\/\//.test(c.loginUrl)) return 'loginUrl must be an https: address.';
    return undefined;
  },
  auth: {
    signIn: {
      label: 'Sign in with your company account',
      state: true,
      start({ callbackUrl, state, language }, ctx) {
        const url = new URL(ctx.config.loginUrl);
        url.searchParams.set('return', callbackUrl);
        url.searchParams.set('state', state);
        // Your login page can show itself in the site's language.
        if (language) url.searchParams.set('lang', language);
        return Response.redirect(url.href, 303);
      },
      async finish({ request, state, language }, ctx) {
        const token = new URL(request.url).searchParams.get('token');
        if (!token) throw new Error('the callback carried no token');
        const result = await verifyJwt({ token, key: ctx.config.key, issuer: ctx.config.issuer, algorithms: ['HS256'], now: ctx.now() }, ctx.fetch);
        if (!result.valid) throw new Error(`token refused: ${result.reason}`);
        const { sub, email, name, status } = result.claims;
        // The site already checked `state` against the browser; the token must have been made for this very sign-in.
        if (result.claims.state !== state) throw new Error('the token was made for another sign-in');
        if (typeof sub !== 'string' || !sub) throw new Error('the token has no sub');
        if (status === 'closed') return { reject: CLOSED[language] ?? CLOSED.en };
        return {
          identity: {
            subject: sub,
            ...(typeof email === 'string' ? { email, emailVerified: true } : {}),
            ...(typeof name === 'string' ? { name } : {}),
          },
        };
      },
    },
  },
};
