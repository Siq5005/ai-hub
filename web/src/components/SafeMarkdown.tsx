import React, { useState } from 'react';
import { Check, Copy } from 'lucide-react';

function isSafeHref(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function renderInline(text: string): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  const pattern = /(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\([^)]+\))/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let key = 0;

  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    if (token.startsWith('**') && token.endsWith('**')) {
      nodes.push(
        <strong key={key++} className="font-semibold text-zinc-100">
          {token.slice(2, -2)}
        </strong>
      );
    } else if (token.startsWith('`') && token.endsWith('`')) {
      nodes.push(
        <code
          key={key++}
          className="rounded-[2px] border border-white/[0.08] bg-white/[0.06] px-1.5 py-0.5 font-mono text-[12px] text-[#FDE68A]"
        >
          {token.slice(1, -1)}
        </code>
      );
    } else if (token.startsWith('[')) {
      const m = token.match(/^\[([^\]]+)\]\(([^)]+)\)$/);
      if (m && isSafeHref(m[2])) {
        nodes.push(
          <a
            key={key++}
            href={m[2]}
            target="_blank"
            rel="noopener noreferrer"
            className="text-[#F4B400] underline decoration-[#F4B400]/40 underline-offset-2 hover:text-[#FDE68A]"
          >
            {m[1]}
          </a>
        );
      } else {
        nodes.push(m ? m[1] : token);
      }
    }
    lastIndex = pattern.lastIndex;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }
  return nodes;
}

function CodeBlock({ lang, code }: { lang: string; code: string }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = () => {
    navigator.clipboard?.writeText(code).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    }).catch(() => {});
  };

  return (
    <div className="my-2.5 overflow-hidden rounded-[3px] border border-white/[0.1] bg-[#070708]">
      <div className="flex items-center justify-between border-b border-white/[0.07] bg-[#111113] px-3 py-1.5 text-[10.5px] text-zinc-400">
        <span className="font-mono uppercase tracking-[0.12em] text-zinc-400">{lang || 'CODE'}</span>
        <button
          type="button"
          onClick={handleCopy}
          className="prts-btn inline-flex items-center gap-1 rounded-[2px] px-1.5 py-0.5 font-mono text-[10.5px] text-zinc-400 hover:bg-white/[0.07] hover:text-zinc-100"
        >
          {copied ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
          {copied ? 'COPIED' : 'COPY'}
        </button>
      </div>
      <pre className="max-h-96 overflow-auto p-3 font-mono text-[12px] leading-relaxed text-zinc-200">
        <code>{code}</code>
      </pre>
    </div>
  );
}

export function SafeMarkdown({ content, className = '' }: { content: string; className?: string }) {
  const lines = String(content ?? '').replace(/\r\n/g, '\n').split('\n');
  const blocks: React.ReactNode[] = [];
  let i = 0;
  let key = 0;

  while (i < lines.length) {
    const line = lines[i];

    const fence = line.match(/^```([A-Za-z0-9._-]*)\s*$/);
    if (fence) {
      const lang = fence[1] || '';
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !lines[i].startsWith('```')) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++;
      blocks.push(<CodeBlock key={key++} lang={lang} code={codeLines.join('\n')} />);
      continue;
    }

    if (!line.trim()) {
      i++;
      continue;
    }

    const heading = line.match(/^(#{1,4})\s+(.+)$/);
    if (heading) {
      const level = heading[1].length;
      const cls =
        level === 1
          ? 'mt-4 mb-2 border-l-2 border-[#F4B400] pl-2.5 text-sm font-bold tracking-tight text-zinc-100'
          : level === 2
            ? 'mt-3.5 mb-1.5 text-[13.5px] font-semibold text-zinc-100'
            : 'mt-2.5 mb-1 text-[13px] font-semibold text-zinc-200';
      blocks.push(
        <div key={key++} className={cls}>
          {renderInline(heading[2])}
        </div>
      );
      i++;
      continue;
    }

    if (/^[-*_]{3,}\s*$/.test(line.trim())) {
      blocks.push(<hr key={key++} className="my-3 border-white/[0.08]" />);
      i++;
      continue;
    }

    if (line.startsWith('>')) {
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i].startsWith('>')) {
        quoteLines.push(lines[i].replace(/^>\s?/, ''));
        i++;
      }
      blocks.push(
        <blockquote
          key={key++}
          className="my-2 border-l-2 border-[#F4B400]/70 bg-[#F4B400]/[0.05] py-1.5 pl-3 pr-2 text-[13px] text-zinc-300"
        >
          {quoteLines.map((q, idx) => (
            <div key={idx}>{renderInline(q)}</div>
          ))}
        </blockquote>
      );
      continue;
    }

    if (
      line.includes('|') &&
      i + 1 < lines.length &&
      /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(lines[i + 1])
    ) {
      const splitRow = (row: string) =>
        row
          .trim()
          .replace(/^\|/, '')
          .replace(/\|$/, '')
          .split('|')
          .map((c) => c.trim());
      const headers = splitRow(line);
      i += 2;
      const bodyRows: string[][] = [];
      while (i < lines.length && lines[i].includes('|') && lines[i].trim()) {
        bodyRows.push(splitRow(lines[i]));
        i++;
      }
      blocks.push(
        <div key={key++} className="my-2.5 overflow-x-auto rounded-[3px] border border-white/[0.09]">
          <table className="w-full border-collapse text-left text-[12px]">
            <thead className="bg-white/[0.04] text-zinc-400">
              <tr>
                {headers.map((h, idx) => (
                  <th key={idx} className="border-b border-white/[0.08] px-3 py-1.5 font-medium">
                    {renderInline(h)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.06] text-zinc-300">
              {bodyRows.map((row, rIdx) => (
                <tr key={rIdx} className="hover:bg-white/[0.02]">
                  {headers.map((_, cIdx) => (
                    <td key={cIdx} className="px-3 py-1.5">
                      {renderInline(row[cIdx] ?? '')}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
      continue;
    }

    if (/^\s*([-*+]|\d+\.)\s+/.test(line)) {
      const orderedMatch = line.match(/^\s*(\d+)\.\s+/);
      const ordered = Boolean(orderedMatch);
      const startNum = orderedMatch ? Number(orderedMatch[1]) : 1;
      const items: string[] = [];
      while (i < lines.length && /^\s*([-*+]|\d+\.)\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*([-*+]|\d+\.)\s+/, ''));
        i++;
      }
      if (ordered) {
        blocks.push(
          <ol
            key={key++}
            start={startNum}
            className="my-2 list-decimal space-y-1 pl-5 text-[13px] leading-relaxed text-zinc-300"
          >
            {items.map((item, idx) => (
              <li key={idx}>{renderInline(item)}</li>
            ))}
          </ol>
        );
      } else {
        blocks.push(
          <ul
            key={key++}
            className="my-2 list-disc space-y-1 pl-5 text-[13px] leading-relaxed text-zinc-300"
          >
            {items.map((item, idx) => (
              <li key={idx}>{renderInline(item)}</li>
            ))}
          </ul>
        );
      }
      continue;
    }

    const paraLines: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !lines[i].startsWith('```') &&
      !lines[i].startsWith('#') &&
      !lines[i].startsWith('>') &&
      !/^\s*([-*+]|\d+\.)\s+/.test(lines[i])
    ) {
      paraLines.push(lines[i]);
      i++;
    }
    blocks.push(
      <p key={key++} className="my-1.5 whitespace-pre-wrap break-words text-[13px] leading-relaxed text-zinc-200">
        {renderInline(paraLines.join('\n'))}
      </p>
    );
  }

  return <div className={`safe-markdown ${className}`}>{blocks}</div>;
}
