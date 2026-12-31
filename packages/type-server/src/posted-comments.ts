/**
 * Comments already saved, by the key their page made for each: a page that heard no answer asks again, and is answered
 * with the one it made, not a second. Kept in memory for the newest {@link POSTED_MAX}: `comments.json` holds what
 * people and the agent read, and a key is of use only until its page heard back.
 */

export const POSTED_MAX = 2000;
const KEY_MAX = 200;

export class PostedComments {
  /** Key → the id of the thread its comment is in, or is being saved to. */
  private readonly threads = new Map<string, Promise<string>>();

  /** Saves with `save`, once per `key` of a `writer`; answers the thread's id. A `key` that is none saves every time. */
  async once(writer: string, key: unknown, save: () => Promise<string>): Promise<string> {
    if (typeof key !== 'string' || !key || key.length > KEY_MAX) return save();
    const id = `${writer}\0${key}`;
    const made = this.threads.get(id);
    if (made) return made;
    const saving = save();
    this.threads.set(id, saving);
    if (this.threads.size > POSTED_MAX) this.threads.delete(this.threads.keys().next().value!);
    try {
      return await saving;
    } catch (error) {
      // Nothing was saved: the next try is the first.
      this.threads.delete(id);
      throw error;
    }
  }
}
