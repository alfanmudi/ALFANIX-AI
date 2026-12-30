import { useState, type ReactNode } from 'react';
import { Check, Copy } from 'lucide-react';

function renderInline(text: string): ReactNode[] {
  const parts: ReactNode[] = [];
  const regex = /(\*\*[^*]+\*\*|`[^`]+`|\*[^*]+\*|\[[^\]]+\]\((https?:\/\/[^\s)]+)\))/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let key = 0;

  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      parts.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    if (token.startsWith('**') && token.endsWith('**')) {
      parts.push(
        <strong key={key++} className="font-semibold text-slate-900 dark:text-white">
          {token.slice(2, -2)}
        </strong>,
      );
    } else if (token.startsWith('`') && token.endsWith('`')) {
      parts.push(
        <code
          key={key++}
          className="px-1.5 py-0.5 rounded-md bg-slate-200/70 dark:bg-slate-800 text-[0.88em] font-mono text-indigo-700 dark:text-teal-300"
        >
          {token.slice(1, -1)}
        </code>,
      );
    } else if (token.startsWith('*') && token.endsWith('*')) {
      parts.push(
        <em key={key++} className="italic">
          {token.slice(1, -1)}
        </em>,
      );
    } else if (token.startsWith('[')) {
      const closeBracket = token.indexOf(']');
      const label = token.slice(1, closeBracket);
      const url = match[2];
      if (url && (url.startsWith('https://') || url.startsWith('http://'))) {
        parts.push(
          <a
            key={key++}
            href={url}
            target="_blank"
            rel="noopener noreferrer"
            className="text-indigo-600 dark:text-teal-400 underline underline-offset-2 hover:opacity-80"
          >
            {label}
          </a>,
        );
      } else {
        parts.push(label);
      }
    }
    lastIndex = regex.lastIndex;
  }

  if (lastIndex < text.length) {
    parts.push(text.slice(lastIndex));
  }
  return parts;
}

function CodeBlock({ language, code }: { language: string; code: string }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = () => {
    navigator.clipboard?.writeText(code).catch(() => {});
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1800);
  };

  return (
    <div className="my-3 overflow-hidden rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-950 text-slate-100">
      <div className="flex items-center justify-between px-4 py-2 bg-slate-900/90 border-b border-slate-800 text-xs text-slate-400">
        <span className="font-mono">{language || 'code'}</span>
        <button
          type="button"
          onClick={handleCopy}
          className="inline-flex items-center gap-1.5 text-slate-300 hover:text-white transition-colors cursor-pointer whitespace-nowrap"
        >
          {copied ? <Check className="w-3.5 h-3.5 text-teal-400" /> : <Copy className="w-3.5 h-3.5" />}
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <pre className="p-4 overflow-x-auto text-xs leading-relaxed font-mono">
        <code>{code}</code>
      </pre>
    </div>
  );
}

export function MarkdownText({ content }: { content: string }) {
  const blocks: ReactNode[] = [];
  const codeFenceRegex = /```([\w+-]*)\n([\s\S]*?)```/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let key = 0;

  const renderProse = (prose: string) => {
    const lines = prose.split('\n');
    let listItems: { ordered: boolean; text: string }[] = [];

    const flushList = () => {
      if (listItems.length === 0) return;
      const ordered = listItems[0].ordered;
      const items = listItems.map((item, i) => (
        <li key={i} className="leading-relaxed">
          {renderInline(item.text)}
        </li>
      ));
      blocks.push(
        ordered ? (
          <ol key={key++} className="my-2 ml-5 list-decimal space-y-1">
            {items}
          </ol>
        ) : (
          <ul key={key++} className="my-2 ml-5 list-disc space-y-1">
            {items}
          </ul>
        ),
      );
      listItems = [];
    };

    lines.forEach((rawLine) => {
      const line = rawLine.trimEnd();
      if (!line.trim()) {
        flushList();
        return;
      }

      const ulMatch = line.match(/^\s*[-*]\s+(.+)/);
      const olMatch = line.match(/^\s*\d+\.\s+(.+)/);
      if (ulMatch) {
        if (listItems.length > 0 && listItems[0].ordered) flushList();
        listItems.push({ ordered: false, text: ulMatch[1] });
        return;
      }
      if (olMatch) {
        if (listItems.length > 0 && !listItems[0].ordered) flushList();
        listItems.push({ ordered: true, text: olMatch[1] });
        return;
      }

      flushList();

      if (line.startsWith('### ')) {
        blocks.push(
          <h4 key={key++} className="mt-4 mb-1.5 text-sm font-semibold font-display text-slate-900 dark:text-white">
            {renderInline(line.slice(4))}
          </h4>,
        );
      } else if (line.startsWith('## ')) {
        blocks.push(
          <h3 key={key++} className="mt-4 mb-2 text-base font-semibold font-display text-slate-900 dark:text-white">
            {renderInline(line.slice(3))}
          </h3>,
        );
      } else if (line.startsWith('# ')) {
        blocks.push(
          <h2 key={key++} className="mt-4 mb-2 text-lg font-semibold font-display text-slate-900 dark:text-white">
            {renderInline(line.slice(2))}
          </h2>,
        );
      } else {
        blocks.push(
          <p key={key++} className="my-2 leading-[1.65]">
            {renderInline(line)}
          </p>,
        );
      }
    });

    flushList();
  };

  while ((match = codeFenceRegex.exec(content)) !== null) {
    if (match.index > lastIndex) {
      renderProse(content.slice(lastIndex, match.index));
    }
    blocks.push(<CodeBlock key={key++} language={match[1]} code={match[2].replace(/\n$/, '')} />);
    lastIndex = codeFenceRegex.lastIndex;
  }

  if (lastIndex < content.length) {
    renderProse(content.slice(lastIndex));
  }

  return <div className="text-[15px] text-slate-800 dark:text-slate-200 break-words">{blocks}</div>;
}
