import { useState } from 'react';
import { Pencil } from 'lucide-react';
import type { UserProfile } from '../shared/types';
import { Avatar, IconButton, type Act } from './ui';
import { defaultUserProfile } from '../shared/profile';

export function SelfProfile({ profile, act }: { profile: UserProfile; act: Act }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(profile);
  const [saving, setSaving] = useState(false);
  const edit = () => {
    setDraft(profile);
    setEditing(true);
  };
  return (
    <div className="contact-detail self-profile">
      <div className="contact-heading">
        <Avatar value={profile.avatar} size={76} />
        <div>
          <h1>{profile.name}</h1>
          <p>我的资料</p>
        </div>
        {!editing && (
          <IconButton title="编辑我的资料" onClick={edit}>
            <Pencil size={20} />
          </IconButton>
        )}
      </div>
      {editing ? (
        <form
          className="self-profile-form"
          onSubmit={async (e) => {
            e.preventDefault();
            setSaving(true);
            try {
              if (await act('profile.save', draft)) setEditing(false);
            } finally {
              setSaving(false);
            }
          }}
        >
          <div className="avatar-picker">
            <Avatar value={draft.avatar} size={64} />
            <div className="row">
              <button
                type="button"
                disabled={saving}
                onClick={async () => {
                  const avatar = await act('avatar.pick');
                  if (avatar) setDraft((value) => ({ ...value, avatar }));
                }}
              >
                上传头像
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => setDraft((value) => ({ ...value, avatar: defaultUserProfile.avatar }))}
              >
                恢复默认头像
              </button>
            </div>
          </div>
          <label>
            名字
            <input
              aria-label="我的名字"
              required
              maxLength={60}
              autoFocus
              value={draft.name}
              disabled={saving}
              onChange={(e) => setDraft({ ...draft, name: e.target.value })}
            />
          </label>
          <label>
            个性签名
            <textarea
              aria-label="我的个性签名"
              rows={3}
              maxLength={160}
              value={draft.description}
              disabled={saving}
              placeholder="写一句介绍自己的话"
              onChange={(e) => setDraft({ ...draft, description: e.target.value })}
            />
          </label>
          <small className="muted">名字用于会话中的显示；已设置的群昵称优先使用。</small>
          <div className="row end">
            <button type="button" disabled={saving} onClick={() => setEditing(false)}>
              取消
            </button>
            <button className="primary" type="submit" disabled={saving || !draft.name.trim()}>
              {saving ? '保存中…' : '保存资料'}
            </button>
          </div>
        </form>
      ) : (
        <div className="profile-rows">
          <div>
            <span>名字</span>
            <strong>{profile.name}</strong>
          </div>
          <div>
            <span>个性签名</span>
            <p>{profile.description || '还没有设置签名'}</p>
          </div>
        </div>
      )}
    </div>
  );
}
