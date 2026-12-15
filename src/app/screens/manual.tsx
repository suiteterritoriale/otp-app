import { Button, Input, Radio, RadioGroup } from "@gouvfr-lasuite/ui-components";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { base32Decode, Base32Error } from "../../core/base32";
import {
  OtpParamsError,
  STEAM_DIGITS,
  STEAM_PERIOD,
  validateOtpParams,
  type OtpAlgorithm,
  type OtpParams,
  type OtpType,
} from "../../core/otp";
import { useI18n, type MessageKey } from "../../i18n";
import { ErrorText, Page } from "../components/layout";
import { SecretInput } from "../components/secret-input";
import { useImportDraft } from "../import-draft";

export function ManualScreen() {
  const { t } = useI18n();
  const navigate = useNavigate();
  const { setEntries } = useImportDraft();
  const [issuer, setIssuer] = useState("");
  const [account, setAccount] = useState("");
  const [secret, setSecret] = useState("");
  const [type, setType] = useState<OtpType | "steam">("totp");
  const [algorithm, setAlgorithm] = useState<OtpAlgorithm>("SHA1");
  const [digits, setDigits] = useState("6");
  const [period, setPeriod] = useState("30");
  const [counter, setCounter] = useState("0");
  const [advanced, setAdvanced] = useState(false);
  const [error, setError] = useState<MessageKey | null>(null);

  function submit() {
    setError(null);
    if (issuer.includes(":") || account.includes(":")) {
      setError("manual.colon");
      return;
    }
    let decoded: Uint8Array;
    try {
      decoded = base32Decode(secret);
    } catch (caught) {
      if (caught instanceof Base32Error) {
        setError("manual.invalidSecret");
        return;
      }
      throw caught;
    }
    const params: OtpParams =
      type === "steam"
        ? {
            type: "totp",
            issuer: issuer.trim(),
            account: account.trim(),
            secret: decoded,
            algorithm: "SHA1",
            digits: STEAM_DIGITS,
            period: STEAM_PERIOD,
            counter: 0,
            steam: true,
          }
        : {
            type,
            issuer: issuer.trim(),
            account: account.trim(),
            secret: decoded,
            algorithm,
            digits: Number(digits),
            period: Number(period),
            counter: Number(counter),
          };
    try {
      validateOtpParams(params);
    } catch (caught) {
      if (caught instanceof OtpParamsError) {
        setError("manual.invalidParams");
        return;
      }
      throw caught;
    }
    setEntries([params]);
    void navigate({ to: "/add/confirm" });
  }

  return (
    <Page title={t("manual.title")} subtitle={t("manual.intro")}>
      <form
        className="stack"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <Input label={t("fields.issuer")} variant="classic" value={issuer} onChange={(e) => setIssuer(e.target.value)} fullWidth />
        <Input label={t("fields.account")} variant="classic" value={account} onChange={(e) => setAccount(e.target.value)} fullWidth />
        <SecretInput
          label={t("fields.secret")}
          variant="classic"
          text={t("manual.secretHint")}
          value={secret}
          onChange={(e) => setSecret(e.target.value)}
          autoCapitalize="characters"
          required
          fullWidth
        />

        <Button
          type="button"
          variant="tertiary"
          color="neutral"
          onClick={() => setAdvanced(!advanced)}
          aria-expanded={advanced}
        >
          {t(advanced ? "manual.hideAdvanced" : "manual.showAdvanced")}
        </Button>

        {advanced && (
          <div className="stack">
            <h2 className="section-title" id="type-label">
              {t("fields.type")}
            </h2>
            <RadioGroup aria-labelledby="type-label">
              <Radio label={t("fields.totp")} name="type" checked={type === "totp"} onChange={() => setType("totp")} />
              <Radio label={t("fields.hotp")} name="type" checked={type === "hotp"} onChange={() => setType("hotp")} />
              <Radio label={t("fields.steam")} name="type" checked={type === "steam"} onChange={() => setType("steam")} />
            </RadioGroup>
          </div>
        )}

        {/* Steam Guard has fixed settings. */}
        {advanced && type !== "steam" && (
          <div className="stack">
            <h2 className="section-title" id="algorithm-label">
              {t("fields.algorithm")}
            </h2>
            <RadioGroup aria-labelledby="algorithm-label">
              {(["SHA1", "SHA256", "SHA512"] as const).map((value) => (
                <Radio
                  key={value}
                  label={value}
                  name="algorithm"
                  checked={algorithm === value}
                  onChange={() => setAlgorithm(value)}
                />
              ))}
            </RadioGroup>
            <Input
              label={t("fields.digits")}
              variant="classic"
              inputMode="numeric"
              value={digits}
              onChange={(e) => setDigits(e.target.value)}
              fullWidth
            />
            {type === "totp" ? (
              <Input
                label={t("fields.period")}
                variant="classic"
                inputMode="numeric"
                value={period}
                onChange={(e) => setPeriod(e.target.value)}
                fullWidth
              />
            ) : (
              <Input
                label={t("fields.counter")}
                variant="classic"
                inputMode="numeric"
                value={counter}
                onChange={(e) => setCounter(e.target.value)}
                fullWidth
              />
            )}
          </div>
        )}

        <ErrorText>{error && t(error)}</ErrorText>
        <Button type="submit" fullWidth>
          {t("common.continue")}
        </Button>
      </form>
    </Page>
  );
}
