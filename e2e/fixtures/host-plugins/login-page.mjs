/**
 * A sign-in button that sends the browser to a login page of the test's own (`loginUrl`) and signs in whoever comes
 * back from it, always the same person. The site binds the round trip to the browser (`state: true`).
 */
export default {
  id: 'login-page',
  apiVersion: 1,
  config: { loginUrl: { type: 'string', required: true } },
  auth: {
    signIn: {
      label: 'Corp SSO',
      state: true,
      start({ callbackUrl, state }, ctx) {
        const url = new URL(ctx.config.loginUrl);
        url.searchParams.set('back', `${callbackUrl}?state=${encodeURIComponent(state)}`);
        return Response.redirect(url.href, 303);
      },
      finish() {
        return { identity: { subject: 'cho', email: 'cho@corp.example', emailVerified: true, name: 'Cho' } };
      },
    },
  },
};
