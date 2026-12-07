import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, Search } from 'lucide-react';
import type { ModelOption } from '../shared/model-catalog';
import { ModelLogo } from './model-logo';

export function ModelInput({
  value,
  onChange,
  models,
  label,
  placeholder,
}: {
  value: string;
  onChange: (value: string) => void;
  models: ModelOption[];
  label: string;
  placeholder: string;
}) {
  const [open, setOpen] = useState(false);
  const [all, setAll] = useState(false);
  const [active, setActive] = useState(-1);
  const [rect, setRect] = useState({ left: 0, top: 0, width: 0, maxHeight: 260 });
  const anchor = useRef<HTMLDivElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const id = useId();
  const options = models
    .filter((m) => all || [m.id, m.name].some((text) => text.toLowerCase().includes(value.toLowerCase())));
  useEffect(() => {
    if (!open) return;
    const position = () => {
      const r = anchor.current!.getBoundingClientRect();
      const below = window.innerHeight - r.bottom - 16;
      const height = Math.min(270, options.length * 38 + 44);
      setRect({
        left: r.left,
        width: r.width,
        top: below >= Math.min(height, 180) ? r.bottom + 5 : Math.max(8, r.top - height - 5),
        maxHeight: Math.max(120, Math.min(270, below >= 180 ? below : r.top - 16)),
      });
    };
    position();
    const outside = (e: PointerEvent) => {
      if (!anchor.current?.contains(e.target as Node) && !menu.current?.contains(e.target as Node))
        setOpen(false);
    };
    document.addEventListener('pointerdown', outside);
    window.addEventListener('resize', position);
    window.addEventListener('scroll', position, true);
    return () => {
      document.removeEventListener('pointerdown', outside);
      window.removeEventListener('resize', position);
      window.removeEventListener('scroll', position, true);
    };
  }, [open, options.length]);
  useEffect(() => {
    if (active >= 0) document.getElementById(`${id}-${active}`)?.scrollIntoView({ block: 'nearest' });
  }, [active, id]);
  const choose = (model: string) => {
    onChange(model);
    setOpen(false);
    setActive(-1);
    input.current?.focus();
  };
  return (
    <div ref={anchor} className="model-input">
      <input
        ref={input}
        role="combobox"
        aria-label={label}
        aria-expanded={open}
        aria-autocomplete="list"
        aria-controls={open ? id : undefined}
        aria-activedescendant={open && active >= 0 ? `${id}-${active}` : undefined}
        autoComplete="off"
        value={value}
        placeholder={placeholder}
        onChange={(e) => {
          onChange(e.target.value);
          setAll(false);
          setOpen(true);
          setActive(-1);
        }}
        onFocus={() => {
          if (models.length) {
            setAll(true);
            setOpen(true);
          }
        }}
        onBlur={() => setOpen(false)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            setOpen(true);
            setActive((n) => Math.max(0, Math.min(options.length - 1, n + (e.key === 'ArrowDown' ? 1 : -1))));
          }
          if (e.key === 'Escape' && open) {
            e.preventDefault();
            e.stopPropagation();
            setOpen(false);
          }
          if (e.key === 'Enter' && open && active >= 0 && options[active]) {
            e.preventDefault();
            choose(options[active].id);
          }
        }}
      />
      <button
        type="button"
        tabIndex={-1}
        aria-label={`展开${label}列表`}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => {
          input.current?.focus();
          setAll(true);
          setOpen(!open);
          setActive(-1);
        }}
      >
        <ChevronDown size={15} />
      </button>
      {open &&
        createPortal(
          <div
            ref={menu}
            id={id}
            role="listbox"
            aria-label={`${label}选项`}
            className="model-options"
            style={rect}
            onMouseDown={(e) => e.preventDefault()}
          >
            <div className="model-options-note">
              <Search size={13} />
              可搜索选择，也可直接填写模型 ID
            </div>
            {options.length ? (
              options.map((model, index) => (
                <div
                  role="option"
                  aria-selected={value === model.id}
                  id={`${id}-${index}`}
                  key={model.id}
                  className={active === index ? 'highlighted' : ''}
                  onPointerMove={() => setActive(index)}
                  onClick={() => choose(model.id)}
                >
                  {model.logo && <ModelLogo url={model.logo} size={18} />}
                  <span title={model.id}>{model.name}</span>
                  {model.multiplier !== undefined && <small title="模型倍率">{model.multiplier}×</small>}
                  {value === model.id && <Check size={15} />}
                </div>
              ))
            ) : (
              <p>暂无匹配项，将使用你输入的模型 ID</p>
            )}
          </div>,
          document.body,
        )}
    </div>
  );
}
