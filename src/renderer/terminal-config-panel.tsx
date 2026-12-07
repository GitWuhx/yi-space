import { useEffect, useState } from 'react';
import { FileCode2, KeyRound, LoaderCircle } from 'lucide-react';
import type {
  CodexConfigDocument,
  CodexConfigFile,
  CodexConfigName,
  TerminalRecord,
} from '../shared/workbench';
import { Modal, type Act } from './ui';
import './terminal-config.css';

export function TerminalConfigPanel({
  terminal,
  revision,
  act,
  saved,
}: {
  terminal: TerminalRecord;
  revision: number;
  act: Act;
  saved: () => void;
}) {
  const [files, setFiles] = useState<CodexConfigFile[]>();
  const [error, setError] = useState('');
  const [opening, setOpening] = useState(false);
  const [document, setDocument] = useState<CodexConfigDocument>();
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    let active = true;
    setError('');
    void window.yispace
      .call<CodexConfigFile[]>('terminal.config.list', terminal.id)
      .then((value) => {
        if (active) setFiles(value);
      })
      .catch((error) => {
        if (active) setError(error.message);
      });
    return () => {
      active = false;
    };
  }, [terminal.id, revision, refresh]);
  const open = async (name: CodexConfigName) => {
    setOpening(true);
    const value = await act('terminal.config.read', { id: terminal.id, name });
    setOpening(false);
    if (value) setDocument(value);
  };
  return (
    <>
      <p className="terminal-config-location" title={files?.[0]?.path.replace(/[\\/][^\\/]+$/, '')}>
        {files?.[0]?.path.replace(/[\\/][^\\/]+$/, '') || 'Codex 配置目录'}
      </p>
      <small>本机配置，同一目录的终端共用</small>
      {error && (
        <p className="workbench-error" role="alert">
          {error}
        </p>
      )}
      <div className="terminal-config-list">
        {(['config.toml', 'auth.json'] as const).map((name) => {
          const file = files?.find((file) => file.name === name);
          return (
            <button key={name} onClick={() => void open(name)} disabled={opening} title={file?.path}>
              {name === 'config.toml' ? <FileCode2 size={17} /> : <KeyRound size={17} />}
              <span>
                <strong>{name}</strong>
                <small>{name === 'config.toml' ? '模型与运行配置' : '登录与认证配置'}</small>
              </span>
              <small>{file ? (!file.exists ? '未创建' : !file.size ? '空文件' : '编辑') : '编辑'}</small>
            </button>
          );
        })}
      </div>
      {document && (
        <ConfigEditor
          key={document.path}
          terminalId={terminal.id}
          document={document}
          onClose={() => setDocument(undefined)}
          saved={() => {
            setDocument(undefined);
            setRefresh((value) => value + 1);
            saved();
          }}
        />
      )}
    </>
  );
}

function ConfigEditor({
  terminalId,
  document,
  onClose,
  saved,
}: {
  terminalId: string;
  document: CodexConfigDocument;
  onClose: () => void;
  saved: () => void;
}) {
  const [content, setContent] = useState(document.content);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [confirmCreate, setConfirmCreate] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const dirty = content !== document.content;
  const close = () => {
    if (busy) return;
    if (dirty) setConfirmDiscard(true);
    else onClose();
  };
  const save = async () => {
    if (busy) return;
    if (!document.exists && !confirmCreate) {
      setConfirmCreate(true);
      return;
    }
    setBusy(true);
    setError('');
    try {
      await window.yispace.call('terminal.config.save', {
        id: terminalId,
        name: document.name,
        content,
        revision: document.revision,
        create: confirmCreate,
      });
      saved();
    } catch (error) {
      setError(error instanceof Error ? error.message : '保存失败，请重试');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title={`编辑 ${document.name}`} onClose={close} wide>
      <div className="terminal-config-editor">
        <div className="terminal-config-editor-info">
          <code title={document.path}>{document.path}</code>
          <span>{dirty ? '未保存' : document.exists ? '已加载' : '未创建'}</span>
        </div>
        <textarea
          aria-label={`${document.name} 内容`}
          value={content}
          spellCheck={false}
          autoComplete="off"
          autoCapitalize="off"
          wrap="off"
          disabled={busy}
          onChange={(event) => {
            setContent(event.target.value);
            setError('');
          }}
          placeholder={document.name === 'auth.json' ? '{\n  \n}' : '# 在这里填写 Codex 配置'}
          onKeyDown={(event) => {
            if ((event.ctrlKey || event.metaKey) && event.key === 's') {
              event.preventDefault();
              void save();
            }
          }}
        />
        {error && (
          <p className="workbench-error" role="alert">
            {error}
          </p>
        )}
        {confirmDiscard ? (
          <div className="terminal-config-actions">
            <span>有未保存的修改，是否放弃？</span>
            <button onClick={() => setConfirmDiscard(false)}>继续编辑</button>
            <button className="danger" onClick={onClose}>
              放弃修改
            </button>
          </div>
        ) : (
          <div className="terminal-config-actions">
            <span role="status">
              {confirmCreate ? `文件不存在，保存时将自动创建 ${document.name}。` : '保存后重启终端生效'}
            </span>
            <button onClick={close} disabled={busy}>
              取消
            </button>
            <button
              className="primary"
              onClick={() => void save()}
              disabled={busy || (document.exists && !dirty)}
            >
              {busy && <LoaderCircle size={14} className="spin" />}
              {busy ? '保存中…' : confirmCreate ? '创建并保存' : '保存'}
            </button>
          </div>
        )}
      </div>
    </Modal>
  );
}
