"use client";

import { Check, ChevronDown } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import styles from "./SelectDropdown.module.css";

export type SelectOption = {
  value: string;
  label: string;
  disabled?: boolean;
};

type SelectDropdownProps = {
  id?: string;
  value: string;
  options: SelectOption[];
  onChange: (value: string) => void;
  placeholder?: string;
  ariaLabel?: string;
  size?: "md" | "sm";
  className?: string;
  disabled?: boolean;
};

export function SelectDropdown({
  id,
  value,
  options,
  onChange,
  placeholder = "Выберите...",
  ariaLabel,
  size = "md",
  className = "",
  disabled = false,
}: SelectDropdownProps) {
  const [open, setOpen] = useState(false);
  const [coords, setCoords] = useState<{ top: number; left: number; width: number } | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const selected = options.find((item) => item.value === value);

  function toggleMenu() {
    if (disabled) return;
    if (open) {
      setOpen(false);
      return;
    }
    if (triggerRef.current) {
      const rect = triggerRef.current.getBoundingClientRect();
      const estimatedHeight = Math.min(options.length * 38 + 16, 260);
      const spaceBelow = window.innerHeight - rect.bottom;
      const top = spaceBelow >= estimatedHeight + 10 ? rect.bottom + 6 : Math.max(10, rect.top - estimatedHeight - 6);
      const width = Math.max(rect.width, 160);
      const left = Math.min(Math.max(10, rect.left), Math.max(10, window.innerWidth - width - 10));
      setCoords({ top, left, width });
    }
    setOpen(true);
  }

  useEffect(() => {
    if (!open) return;
    function handleOutside(event: MouseEvent) {
      const target = event.target as Node;
      if (triggerRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setOpen(false);
    }
    function handleKey(event: KeyboardEvent) {
      if (event.key === "Escape") setOpen(false);
    }
    function handleResize() {
      setOpen(false);
    }
    document.addEventListener("mousedown", handleOutside);
    document.addEventListener("keydown", handleKey);
    window.addEventListener("resize", handleResize);
    return () => {
      document.removeEventListener("mousedown", handleOutside);
      document.removeEventListener("keydown", handleKey);
      window.removeEventListener("resize", handleResize);
    };
  }, [open]);

  return (
    <div className={`${styles.root} ${className}`}>
      {id ? <input type="hidden" id={id} value={value} readOnly /> : null}
      <button
        ref={triggerRef}
        type="button"
        className={`${styles.trigger} ${size === "sm" ? styles.triggerSm : ""} ${open ? styles.triggerOpen : ""}`}
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        disabled={disabled}
        onClick={toggleMenu}
      >
        <span className={selected ? styles.valueText : styles.placeholder}>
          {selected ? selected.label : placeholder}
        </span>
        <ChevronDown
          size={size === "sm" ? 15 : 16}
          className={`${styles.chevron} ${open ? styles.chevronOpen : ""}`}
          aria-hidden
        />
      </button>

      {open && coords && typeof document !== "undefined"
        ? createPortal(
            <div
              ref={menuRef}
              className={styles.menu}
              style={{ top: coords.top, left: coords.left, width: coords.width }}
              role="listbox"
              aria-label={ariaLabel}
              onMouseDown={(event) => event.stopPropagation()}
            >
              {options.map((opt) => {
                const isSelected = opt.value === value;
                return (
                  <button
                    key={`${opt.value}-${opt.label}`}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    disabled={opt.disabled}
                    className={`${styles.option} ${isSelected ? styles.optionSelected : ""}`}
                    onClick={() => {
                      if (opt.disabled) return;
                      onChange(opt.value);
                      setOpen(false);
                    }}
                  >
                    <span className={styles.optionLabel}>{opt.label}</span>
                    {isSelected ? <Check size={15} className={styles.checkIcon} aria-hidden /> : null}
                  </button>
                );
              })}
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}
