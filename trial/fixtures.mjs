import { execFileSync } from 'node:child_process'

export function readFixtures() {
  const found = new Set()
  for (const f of ['CwaTipTapEditor', 'y-seed', 'link-rel', 'language', 'heading-id', 'remote-content']) for (const [, h] of execFileSync('git', ['show', `5ac830a:src/runtime/tiptap/${f}.spec.ts`], { cwd: new URL('..', import.meta.url).pathname, encoding: 'utf8' }).matchAll(/['`](<[a-z][^'`$]*>)['`]/g)) found.add(h)
  return [...found, '<p>a & b &lt; c &gt; d "q" \' z</p>', '<p>x&nbsp;y  z</p>', '<p><a href="/a?b=1&amp;c=2">q</a></p>', '<h2 id="a">T</h2><pre><code class="language-js">a < b\n  c</code></pre>', '<p>a<br>b</p><hr><blockquote><p>q</p></blockquote><ol start="3"><li><p>x</p></li></ol>', '<p><strong><em><s><u><code>x</code></u></s></em></strong></p>', '<p><a href="/a?x=<b>&quot;">q</a></p>', '<p>é 👩‍👧 مرحبا</p>', '<p></p>', '', '<table><tr><td>x</td></tr></table>', 'plain', '<p><a href="javascript:alert(1)">x</a><img src=x onerror=alert(1)></p>']
}
