import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export function builtinSkill(id: 'qq-mail' | 'tmeet' | 'tencent-docs') {
  return readFileSync(join(__dirname, '../../assets/plugins', id, 'SKILL.md'), 'utf8');
}
