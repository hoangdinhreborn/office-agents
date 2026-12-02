import {
  IconBold, IconItalic, IconLink, IconList, IconListNumbers, IconUnderline, IconArrowBackUp, IconArrowForwardUp,
} from '@tabler/icons-react';
import { EditorContent, useEditor, useEditorState, type JSONContent } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { useEffect, useState } from 'react';

export interface EmailBody {
  text: string;
  html?: string | null;
}

export function plainEmailHtml(text: string): string {
  const escape = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return text.replace(/\r\n?/g, '\n').split(/\n[ \t]*\n/).map((block) => {
    const lines = block.split('\n');
    const firstBullet = lines.findIndex((line) => /^-\s+\S/.test(line));
    if (firstBullet >= 0 && lines.slice(firstBullet).every((line) => /^-\s+\S/.test(line))) {
      const heading = lines.slice(0, firstBullet).map(escape).join('<br>');
      const items = lines.slice(firstBullet).map((line) => `<li><p>${escape(line.replace(/^-\s+/, ''))}</p></li>`).join('');
      return `${heading ? `<p>${heading}</p>` : ''}<ul>${items}</ul>`;
    }
    return `<p>${lines.map(escape).join('<br>')}</p>`;
  }).join('');
}

export function emailPlainText(node: JSONContent): string {
  const children = node.content || [];
  switch (node.type) {
    case 'text': {
      const text = node.text || '';
      const url = node.marks?.find((mark) => mark.type === 'link')?.attrs?.href;
      return typeof url === 'string' && url !== text ? `${text} (${url})` : text;
    }
    case 'hardBreak':
      return '\n';
    case 'bulletList':
    case 'orderedList':
      return children.map((child, index) => {
        const bullet = node.type === 'bulletList' ? '-' : `${Number(node.attrs?.start || 1) + index}.`;
        return `${bullet} ${emailPlainText(child).replace(/\n/g, '\n  ')}`;
      }).join('\n');
    case 'paragraph':
      return children.map(emailPlainText).join('');
    default:
      return children.map(emailPlainText).join('\n\n');
  }
}

const extensions = [StarterKit.configure({
  heading: false, code: false, codeBlock: false, horizontalRule: false,
  link: { openOnClick: false },
})];

export function EmailBodyEditor({ value, onChange, disabled = false, loading = false, id }: {
  value: EmailBody;
  onChange: (value: EmailBody) => void;
  disabled?: boolean;
  loading?: boolean;
  id?: string;
}) {
  const [linkInput, setLinkInput] = useState<string | null>(null);
  const [linkError, setLinkError] = useState(false);
  const editor = useEditor({
    extensions,
    content: value.html || plainEmailHtml(value.text),
    editable: !disabled && !loading,
    editorProps: {
      attributes: {
        ...(id ? { id } : {}),
        role: 'textbox', 'aria-label': 'Nội dung email', 'aria-multiline': 'true',
        class: 'min-h-[150px] p-3 text-[14px] leading-[22px] break-words [&_p+p]:mt-3 [&_ul]:my-2 [&_ul]:list-disc [&_ol]:my-2 [&_ol]:list-decimal [&_ul]:pl-6 [&_ol]:pl-6 [&_blockquote]:border-l [&_blockquote]:pl-3 [&_a]:text-[var(--accent-ink)] [&_a]:underline',
      },
    },
    onUpdate: ({ editor: current }) => onChange({ text: emailPlainText(current.getJSON()), html: current.getHTML() }),
  });
  const format = useEditorState({
    editor,
    selector: ({ editor: current }) => current ? {
      bold: current.isActive('bold'), italic: current.isActive('italic'), underline: current.isActive('underline'),
      bullet: current.isActive('bulletList'), ordered: current.isActive('orderedList'), link: current.isActive('link'),
      undo: current.can().undo(), redo: current.can().redo(),
    } : null,
  });

  useEffect(() => {
    if (!editor) return;
    const html = value.html || plainEmailHtml(value.text);
    if (editor.getHTML() !== html && (value.html || emailPlainText(editor.getJSON()) !== value.text)) {
      editor.commands.setContent(html, { emitUpdate: false });
    }
  }, [editor, value.html, value.text]);

  useEffect(() => { editor?.setEditable(!disabled && !loading, false); }, [editor, disabled, loading]);

  if (!editor) return null;
  const applyLink = () => {
    const href = linkInput?.trim() || '';
    let url: URL;
    try {
      url = new URL(href);
      if (!['http:', 'https:', 'mailto:'].includes(url.protocol)) throw new Error();
    } catch {
      setLinkError(true);
      return;
    }
    const chain = editor.chain().focus();
    if (editor.state.selection.empty && !editor.isActive('link')) {
      chain.insertContent({ type: 'text', text: href, marks: [{ type: 'link', attrs: { href } }] }).run();
    } else {
      chain.extendMarkRange('link').setLink({ href }).run();
    }
    setLinkInput(null);
  };

  const controls = [
    { label: 'Đậm', Icon: IconBold, active: format?.bold, action: () => editor.chain().focus().toggleBold().run() },
    { label: 'Nghiêng', Icon: IconItalic, active: format?.italic, action: () => editor.chain().focus().toggleItalic().run() },
    { label: 'Gạch chân', Icon: IconUnderline, active: format?.underline, action: () => editor.chain().focus().toggleUnderline().run() },
    { label: 'Danh sách dấu đầu dòng', Icon: IconList, active: format?.bullet, action: () => editor.chain().focus().toggleBulletList().run() },
    { label: 'Danh sách đánh số', Icon: IconListNumbers, active: format?.ordered, action: () => editor.chain().focus().toggleOrderedList().run() },
    { label: 'Liên kết', Icon: IconLink, active: format?.link, action: () => {
      setLinkInput(String(editor.getAttributes('link').href || ''));
      setLinkError(false);
    } },
    { label: 'Hoàn tác', Icon: IconArrowBackUp, unavailable: !format?.undo, action: () => editor.chain().focus().undo().run() },
    { label: 'Làm lại', Icon: IconArrowForwardUp, unavailable: !format?.redo, action: () => editor.chain().focus().redo().run() },
  ];
  return (
    <div aria-busy={loading} className="rounded-[var(--ds-radius-md)] border border-[var(--border)]">
      {!disabled && (
        <div role="group" aria-label="Định dạng email" className="flex flex-wrap gap-1 border-b border-[var(--border)] p-1.5">
          {controls.map(({ label, Icon, active, unavailable, action }) => loading
            ? <span key={label} aria-hidden="true" className="skeleton-block size-8" /> : (
            <button key={label} type="button" aria-label={label} title={label} aria-pressed={active}
              disabled={unavailable} onMouseDown={(event) => event.preventDefault()} onClick={action}
              className={`inline-flex size-8 items-center justify-center rounded-[var(--ds-radius-xs)] hover:bg-[var(--surface-control)] disabled:opacity-40 ${active ? 'bg-[var(--surface-control)] text-[var(--accent-ink)]' : 'text-[var(--text)]'}`}>
              <Icon size={17} aria-hidden="true" />
            </button>
          ))}
        </div>
      )}
      {!disabled && !loading && linkInput !== null && (
        <div className="flex flex-wrap items-center gap-2 border-b border-[var(--border)] p-2 text-[13px]">
          <input aria-label="Địa chỉ liên kết" placeholder="https://" type="text" value={linkInput}
            onChange={(event) => { setLinkInput(event.target.value); setLinkError(false); }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') { event.preventDefault(); applyLink(); }
              if (event.key === 'Escape') { event.stopPropagation(); setLinkInput(null); }
            }}
            className="min-w-[130px] flex-1 rounded-[6px] bg-[var(--surface-control)] p-2" />
          <button type="button" className="font-semibold text-[var(--accent-ink)]" onClick={applyLink}>Áp dụng</button>
          {format?.link && <button type="button" onClick={() => {
            editor.chain().focus().extendMarkRange('link').unsetLink().run();
            setLinkInput(null);
          }}>Gỡ liên kết</button>}
          <button type="button" onClick={() => setLinkInput(null)}>Hủy</button>
          {linkError && <span role="alert" className="w-full text-[var(--destroy-fg)]">Nhập liên kết http://, https:// hoặc mailto: hợp lệ.</span>}
        </div>
      )}
      <div className="relative">
        <EditorContent editor={editor} className={loading ? 'invisible' : undefined} />
        {loading && <div aria-hidden="true" className="pointer-events-none absolute inset-0 flex flex-col gap-2 p-3">
          <span className="skeleton-block h-4 w-3/4" />
          <span className="skeleton-block h-4 w-11/12" />
          <span className="skeleton-block h-4 w-1/2" />
        </div>}
      </div>
    </div>
  );
}
