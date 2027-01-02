/** An operating system's key store for tests, in memory: no test touches the person's own. */

import { SecretStoreError, type SecretStore } from '../src/secret-store.ts';

/** A key store in memory. `broken` makes one of its calls fail; `wrong` makes it give back something else. */
export function memoryStore(keeps = true) {
  const kept = new Map<string, string>();
  const state = { broken: null as null | 'put' | 'get' | 'remove', wrong: false, asked: [] as string[], beforePut: null as null | (() => void) };
  const maybe = (call: 'put' | 'get' | 'remove') => {
    state.asked.push(call);
    if (state.broken === call) throw new SecretStoreError('the keychain is locked, or this session may not use it');
  };
  const store: SecretStore = {
    name: keeps ? 'keychain' : 'dpapi',
    keeps,
    async put(id, secret) {
      maybe('put');
      state.beforePut?.();
      if (!keeps) return `dpapi:${Buffer.from(secret).reverse().toString('base64')}`;
      kept.set(id, secret);
      return `oskey:${id}`;
    },
    async get(reference) {
      maybe('get');
      const body = reference.slice(reference.indexOf(':') + 1);
      const secret = keeps ? kept.get(body) : Buffer.from(body, 'base64').reverse().toString();
      if (secret === undefined) throw new SecretStoreError('the keychain does not have it');
      return state.wrong ? `${secret}x` : secret;
    },
    async remove(id) {
      maybe('remove');
      kept.delete(id);
    },
  };
  return { store, kept, state };
}
