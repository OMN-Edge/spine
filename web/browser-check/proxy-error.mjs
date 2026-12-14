// The checks put a small proxy in front of the server they start. When that server stops answering (it ended, or something outside the check stopped it),
// a request the proxy passes on fails with ECONNREFUSED; unhandled, that error ended the whole run with a stack trace and no word of why.

let said = false;

/** A request to the server that fails is answered 502, so the step that made it fails as a step; the first such failure is said once, with its code. */
export function answerWhenServerGone(up, res) {
  up.on('error', e => {
    if (!said) { said = true; console.error(`proxy: the server under test did not answer (${e.code ?? e.message}). Did it stop, or did something outside this check stop it?`); }
    if (!res.headersSent) res.writeHead(502, { 'content-type': 'text/plain' });
    res.end('the server under test did not answer');
  });
}
