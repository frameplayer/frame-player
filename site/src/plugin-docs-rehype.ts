/*
  The documentation's Markdown files are written to be read in the repository: their links are relative to the
  file, their title is a `# heading`, their tables are as wide as they are. On the site (`plugin-docs.ts`) a
  link has to lead to the page it names or to the file on GitHub, the title is the layout's, and a table scrolls
  in its own box rather than widening a phone's page. This does that, for those files only: every other page of
  the site is MDX written for the site and is left alone.
*/
import { docLink, pageOfDisk } from './plugin-docs.ts'

interface Node {
  type: string
  tagName?: string
  properties?: Record<string, unknown>
  children?: Node[]
}

function walk(node: Node, visit: (node: Node, parent: Node, index: number) => void): void {
  node.children?.forEach((child, i) => {
    visit(child, node, i)
    walk(child, visit)
  })
}

export function rehypePluginDocs() {
  return (tree: Node, file: { path?: string; history?: string[] }) => {
    const page = pageOfDisk(file.path ?? file.history?.[0] ?? '')
    if (!page) return

    // The layout prints the title.
    const first = tree.children?.findIndex((n) => n.type === 'element' && n.tagName === 'h1') ?? -1
    if (first >= 0) tree.children!.splice(first, 1)

    walk(tree, (node, parent, index) => {
      if (node.type !== 'element') return
      if (node.tagName === 'a' && typeof node.properties?.href === 'string') {
        const href = docLink(page.file, node.properties.href)
        node.properties.href = href
        if (/^https?:/.test(href)) node.properties.rel = 'noopener'
      }
      if (node.tagName === 'table' && parent.tagName !== 'div') {
        parent.children![index] = { type: 'element', tagName: 'div', properties: { className: ['table-wrap'] }, children: [node] }
      }
    })
  }
}
