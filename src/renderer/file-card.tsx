import { useEffect, useState } from 'react';
import { FileText, Folder, X } from 'lucide-react';
import type { Attachment } from '../shared/types';
import type { Act } from './ui';

export function fileSize(size: number) {
  return size < 1024
    ? `${size} B`
    : size < 1024 * 1024
      ? `${(size / 1024).toFixed(1)} KB`
      : `${(size / 1024 / 1024).toFixed(1)} MB`;
}
export function FileGlyph({ attachment }: { attachment: Attachment }) {
  if (attachment.kind === 'folder')
    return <span className="file-glyph" aria-hidden="true"><Folder size={38} strokeWidth={1.2} /></span>;
  const { name } = attachment;
  const ext = name.split('.').at(-1)?.toLowerCase() ?? '';
  const kind = ['doc', 'docx'].includes(ext)
    ? 'word'
    : ['xls', 'xlsx', 'csv'].includes(ext)
      ? 'sheet'
      : ['ppt', 'pptx'].includes(ext)
        ? 'slide'
        : ext === 'pdf'
          ? 'pdf'
          : 'plain';
  return (
    <span className={`file-glyph ${kind}`} aria-hidden="true">
      <FileText size={38} strokeWidth={1.2} />
      <b>{{ word: 'W', sheet: 'X', slide: 'P', pdf: 'PDF', plain: ext.toUpperCase().slice(0, 4) }[kind]}</b>
    </span>
  );
}
export function DraftFileCard({
  attachment,
  act,
  remove,
}: {
  attachment: Attachment;
  act: Act;
  remove: () => void;
}) {
  const [image, setImage] = useState('');
  useEffect(() => {
    let cancelled = false;
    if (attachment.kind === 'image')
      void act('attachment.image', attachment.id).then((value) => {
        if (!cancelled && value) setImage(value);
      });
    return () => {
      cancelled = true;
    };
  }, [attachment.id]);
  return (
    <div className="draft-file-card">
      <div className="draft-file-name">
        <strong title={attachment.name}>{attachment.name}</strong>
        <small>{fileSize(attachment.size)}</small>
        {attachment.context && (
          <small
            className={`attachment-context-note ${attachment.context.status}`}
            title={attachment.context.notice}
          >
            {attachment.context.status === 'unavailable' || attachment.kind === 'folder'
              ? attachment.context.notice
              : attachment.context.status === 'partial'
                ? '部分内容已就绪'
                : attachment.kind === 'image'
                  ? '图片已就绪'
                  : '正文已就绪'}
          </small>
        )}
      </div>
      {image ? (
        <img className="draft-file-image" src={image} alt={attachment.name} />
      ) : (
        <FileGlyph attachment={attachment} />
      )}
      <button
        type="button"
        className="draft-file-remove"
        aria-label={`移除附件 ${attachment.name}`}
        onClick={remove}
      >
        <X size={13} />
      </button>
    </div>
  );
}
