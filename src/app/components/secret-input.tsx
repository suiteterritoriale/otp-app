import { Input } from "@gouvfr-lasuite/ui-components";
import { useState, type ComponentProps } from "react";
import { useI18n } from "../../i18n";
import { Icon } from "./icon";

/**
 * Text field for a secret key or a backup code. Hidden by default as a
 * password: keyboards (Gboard, SwiftKey...) do not learn what is typed in such
 * fields, and the text is not shown over a shoulder. A button shows it to
 * check for typos.
 */
export function SecretInput(props: Omit<ComponentProps<typeof Input>, "type" | "rightIcon">) {
  const { t } = useI18n();
  const [visible, setVisible] = useState(false);
  return (
    <Input
      {...props}
      type={visible ? "text" : "password"}
      autoComplete="off"
      autoCorrect="off"
      spellCheck={false}
      // Password managers must not offer to save it.
      data-1p-ignore="true"
      data-lpignore="true"
      data-bwignore="true"
      rightIcon={
        // type="button": inside a form, the default type would submit it.
        <button
          type="button"
          className="secret-toggle"
          aria-label={t(visible ? "common.hide" : "common.show")}
          aria-pressed={visible}
          onClick={() => setVisible(!visible)}
        >
          <Icon name={visible ? "visibility_off" : "visibility"} />
        </button>
      }
    />
  );
}
