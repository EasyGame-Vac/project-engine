import type { ReactNode } from 'react';

function inlineNodes(text: string) {
  const parts = text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g).filter((part) => part.length > 0);
  return parts.map((part, index) => {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return <strong key={index}>{part.slice(2, -2)}</strong>;
    }
    if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
      return <code key={index}>{part.slice(1, -1)}</code>;
    }
    return <span key={index}>{part}</span>;
  });
}

/** 轻量 Markdown 展示：标题、段落、无序/有序列表、粗体与行内代码。 */
export function MarkdownView({ text }: { text: string }) {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const blocks: ReactNode[] = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index]!;
    if (line.trim().length === 0) {
      index += 1;
      continue;
    }
    const heading = /^(#{1,6})\s+(.+)$/.exec(line);
    if (heading) {
      const level = heading[1]!.length;
      const content = inlineNodes(heading[2]!);
      if (level <= 2) blocks.push(<h3 key={index}>{content}</h3>);
      else if (level === 3) blocks.push(<h4 key={index}>{content}</h4>);
      else blocks.push(<h5 key={index}>{content}</h5>);
      index += 1;
      continue;
    }
    if (/^-\s+/.test(line)) {
      const items: string[] = [];
      while (index < lines.length && /^-\s+/.test(lines[index]!)) {
        items.push(lines[index]!.replace(/^-\s+/, ''));
        index += 1;
      }
      blocks.push(
        <ul key={index}>
          {items.map((item, i) => (
            <li key={i}>{inlineNodes(item)}</li>
          ))}
        </ul>,
      );
      continue;
    }
    if (/^\d+\.\s+/.test(line)) {
      const items: string[] = [];
      while (index < lines.length && /^\d+\.\s+/.test(lines[index]!)) {
        items.push(lines[index]!.replace(/^\d+\.\s+/, ''));
        index += 1;
      }
      blocks.push(
        <ol key={index}>
          {items.map((item, i) => (
            <li key={i}>{inlineNodes(item)}</li>
          ))}
        </ol>,
      );
      continue;
    }
    const paragraph: string[] = [];
    while (
      index < lines.length &&
      lines[index]!.trim().length > 0 &&
      !/^(#{1,6})\s+/.test(lines[index]!) &&
      !/^-\s+/.test(lines[index]!) &&
      !/^\d+\.\s+/.test(lines[index]!)
    ) {
      paragraph.push(lines[index]!);
      index += 1;
    }
    blocks.push(<p key={index}>{inlineNodes(paragraph.join(' '))}</p>);
  }
  if (blocks.length === 0) return <p className="muted">（暂无详细描述）</p>;
  return <div className="requirement-markdown">{blocks}</div>;
}
