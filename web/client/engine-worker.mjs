import init, {prepare, render} from '/wasm/engine.js';

let ready;
self.onmessage = async ({data: {id, action, args}}) => {
  try {
    await (ready ??= init().catch(error => { ready = undefined; throw error; }));
    const bytes = (action === 'prepare' ? prepare : render)(...args);
    self.postMessage({id, bytes}, [bytes.buffer]);
  } catch (error) {
    self.postMessage({id, error: String(error?.message ?? error)});
  }
};
