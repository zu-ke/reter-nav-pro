import { lazy, memo } from 'react'
import Markdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import rehypeHighlight from 'rehype-highlight'
import 'highlight.js/styles/github-dark.css'
import { CopyButton } from './CopyButton'
import './markdown.css'

const MathMarkdown = lazy(() => import('./MathMarkdown'))

type Tree = { value?: string; children?: Tree[] }
function plain(node?: Tree): string {
  return node?.value ?? node?.children?.map(plain).join('') ?? ''
}
const components: Components = {
  pre({ node, children }) {
    const code = node?.children[0]
    const language = code?.type === 'element' ? String(code.properties.className ?? '').match(/language-([\w#+.-]+)/)?.[1] : ''
    return <div className="md-code">
      <div><span>{language || '代码'}</span><CopyButton label="复制代码" text={plain(node as Tree).replace(/\n$/, '')} /></div>
      <pre>{children}</pre>
    </div>
  },
  table({ children }) {
    return <div className="md-table" tabIndex={0} role="region" aria-label="表格"><table>{children}</table></div>
  },
  a({ href, children, title }) {
    if (href?.startsWith('#')) return <a href={href} onClick={event => {
      event.preventDefault()
      document.getElementById(href.slice(1))?.scrollIntoView({ block: 'nearest' })
    }}>{children}</a>
    return href && /^(https?:\/\/|mailto:)/i.test(href)
      ? <a href={href} title={title} target="_blank" rel="noopener noreferrer nofollow">{children}</a>
      : <span>{children}</span>
  },
  // Remote image fetches could disclose a private prompt or the user's address.
  img({ alt, src }) {
    return src && /^https?:\/\//i.test(src)
      ? <a href={src} target="_blank" rel="noopener noreferrer nofollow">{alt || '图片'}</a> : <span>{alt}</span>
  },
}
export default memo(function RichText({ text }: { text: string }) {
  return <div className="chat-markdown">
    {/\$[^$]+\$|\\\(|\\\[/.test(text) ? <MathMarkdown text={text} components={components} /> :
      <Markdown skipHtml components={components} remarkPlugins={[remarkGfm]} rehypePlugins={[rehypeHighlight]}>
        {text}
      </Markdown>}
  </div>
})
