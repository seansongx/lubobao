// 软件内反馈：提交到 xiaofany.com，请求在 Rust 里发（src-tauri/src/licensing）。

import { useId, useState, type FormEvent } from "react";
import { Loader2Icon } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { api } from "@/lib/api";
import { FieldRow } from "@/pages/settings/fields";

/** 与服务端一致；字数按去掉首尾空白后算。 */
const CONTENT_MAX = 1000;
const CONTACT_MAX = 200;

/** 切换设置分组会卸载表单，草稿放在外面，提交成功后才清空。 */
let draft = { content: "", contact: "" };

const errorText: Record<string, string> = {
  rate_limited: "提交太频繁，稍后再试",
  unavailable: "没提交上，检查网络后重试",
};

function describe(error: unknown): string {
  const { code } = (error ?? {}) as { code?: string };
  return (code && errorText[code]) || "没提交上，稍后再试";
}

export function FeedbackForm() {
  const id = useId();
  const [content, setContentState] = useState(draft.content);
  const [contact, setContactState] = useState(draft.contact);
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const length = content.trim().length;
  const over = length > CONTENT_MAX;
  const problem = over ? `超出 ${length - CONTENT_MAX} 字` : error;

  const setContent = (value: string) => {
    draft = { ...draft, content: value };
    setContentState(value);
    setError(undefined);
  };
  const setContact = (value: string) => {
    draft = { ...draft, contact: value };
    setContactState(value);
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || over) return;
    if (length === 0) {
      setError("还没写内容");
      return;
    }
    setBusy(true);
    setError(undefined);
    try {
      await api.submitFeedback(content.trim(), contact.trim());
      setContent("");
      setContact("");
      toast.success("反馈已提交");
    } catch (reason) {
      setError(describe(reason));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={(event) => void submit(event)} className="flex flex-col divide-y">
      <FieldRow label="反馈内容" htmlFor={`${id}-content`} error={problem} errorId={`${id}-error`} stacked>
        <div className="flex w-full flex-col gap-1">
          <Textarea
            id={`${id}-content`}
            className="max-h-60 min-h-24"
            placeholder="遇到了什么问题，或者想要什么功能"
            value={content}
            onChange={(event) => setContent(event.target.value)}
            readOnly={busy}
            aria-invalid={problem ? true : undefined}
            aria-describedby={problem ? `${id}-error` : undefined}
          />
          <span className="self-end text-xs text-muted-foreground tabular-nums">
            {length} / {CONTENT_MAX}
          </span>
        </div>
      </FieldRow>
      <FieldRow label="联系方式" description="选填，填了才能收到回复" htmlFor={`${id}-contact`}>
        <Input
          id={`${id}-contact`}
          className="w-72"
          placeholder="邮箱、微信或 QQ"
          value={contact}
          onChange={(event) => setContact(event.target.value)}
          readOnly={busy}
          maxLength={CONTACT_MAX}
          autoComplete="off"
          spellCheck={false}
        />
      </FieldRow>
      <div className="flex items-center gap-5 px-3 py-2.5">
        <p className="m-0 flex-1 text-xs text-muted-foreground">
          会一起发送软件版本、系统版本和本机的授权（含设备标识和激活码尾号，没有完整激活码），不发送日志
        </p>
        <Button type="submit" size="sm" disabled={busy || over}>
          {busy && <Loader2Icon className="animate-spin" aria-hidden />}
          提交
        </Button>
      </div>
    </form>
  );
}
