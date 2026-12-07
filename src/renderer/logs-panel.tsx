import { useEffect, useState } from 'react';
import { FolderOpen, FileText, RefreshCw } from 'lucide-react';
import type { Act } from './ui';
interface LogStatus {
  directory: string;
  defaultDirectory: string;
  retentionDays: number;
  error: string;
  files: { name: string; size: number }[];
}
export function LogsPanel({ act }: { act: Act }) {
  const [data, setData] = useState<LogStatus>();
  const [busy, setBusy] = useState(false);
  const refresh = () =>
    void act('logs.list').then((value) => {
      if (value) setData(value);
    });
  useEffect(refresh, []);
  const change = async (reset: boolean) => {
    setBusy(true);
    try {
      if (await act('logs.location', { reset })) refresh();
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="logs-panel">
      <h3>诊断日志</h3>
      <p>
        按天记录启动、连接状态与错误信息，自动保留最近 7
        天。排查问题时，可以将对应日期的日志文件发送给开发者。
      </p>
      <p>聊天正文、文件内容、命令参数和登录凭据不会写入日志。</p>
      <div className="logs-path">
        <small>保存位置</small>
        {data?.directory ?? '正在读取…'}
      </div>
      <div className="row">
        <button onClick={() => void act('logs.open')}>
          <FolderOpen size={16} />
          打开日志文件夹
        </button>
        <button disabled={busy} onClick={() => void change(false)}>
          更改位置
        </button>
        <button
          disabled={busy || data?.directory === data?.defaultDirectory}
          onClick={() => void change(true)}
        >
          恢复默认位置
        </button>
      </div>
      {data?.error && (
        <p className="connection-error" role="alert">
          {data.error}
        </p>
      )}
      <div className="logs-files">
        <div>
          <strong>最近日志</strong>
          <span />
          <button onClick={refresh} aria-label="刷新日志列表">
            <RefreshCw size={14} />
          </button>
        </div>
        {data?.files.map((file) => (
          <div key={file.name}>
            <FileText size={16} />
            <span>{file.name}</span>
            <small>{file.size < 1024 ? `${file.size} B` : `${(file.size / 1024).toFixed(1)} KB`}</small>
          </div>
        ))}
        {data && !data.files.length && <p className="muted">暂无日志文件</p>}
      </div>
    </section>
  );
}
