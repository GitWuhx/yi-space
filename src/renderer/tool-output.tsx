import { useState } from 'react';

/** Keep streaming output compact; the copy control always uses the original text. */
export function ToolOutput({ text, active = false }: { text: string; active?: boolean }) {
  const [expanded, setExpanded] = useState(false);
  const lines = text.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n');
  const remaining = Math.max(0, lines.length - 3);
  return (
    <div className={`tool-output${expanded ? ' expanded' : ''}`}>
      <pre>
        {text
          ? expanded
            ? text
            : lines.slice(0, 3).join('\n')
          : active
            ? '正在等待工具输出…'
            : '暂无输出内容'}
      </pre>
      {remaining > 0 && (
        <button
          className="tool-output-toggle"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? '收起 · 仅显示 3 行' : `还有 ${remaining} 行 · 查看更多`}
        </button>
      )}
    </div>
  );
}
