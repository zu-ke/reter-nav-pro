import Markdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import rehypeKatex from 'rehype-katex'
import rehypeHighlight from 'rehype-highlight'
import 'katex/dist/katex.min.css'

// Models commonly return both dollar and LaTeX delimiters. Leave code examples alone.
function normalizeMath(text: string) {
  return text.replace(/```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)|`[^`\n]*`|\\\[([\s\S]*?)\\\]|\\\((.+?)\\\)/g,
    (source, block, inline) => block !== undefined ? `\n\n$$\n${block}\n$$\n\n` : inline ? `$${inline}$` : source)
}

export default function MathMarkdown({ text, components }: { text: string; components: Components }) {
  return <Markdown skipHtml components={components} remarkPlugins={[remarkGfm, remarkMath]}
    rehypePlugins={[[rehypeKatex, { trust: false, strict: false, maxSize: 20, maxExpand: 500 }], rehypeHighlight]}>
    {normalizeMath(text)}
  </Markdown>
}
