import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useLanguage } from "@/contexts/LanguageContext";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { toast } from "sonner";
import { Save, Loader2, Trash2, BarChart3, Code2, CheckCircle2, AlertTriangle, FlaskConical } from "lucide-react";
import { testMetaCapiConnection, type MetaCapiTestResult } from "@/lib/metaCapiClient";

// ─── Shared hooks ───
function useTrackingSave() {
  const queryClient = useQueryClient();
  const { t } = useLanguage();

  const saveMutation = useMutation({
    mutationFn: async ({ key, value }: { key: string; value: string }) => {
      const { error } = await supabase
        .from("app_settings")
        .upsert({ key, value, updated_at: new Date().toISOString() }, { onConflict: "key" });
      if (error) {
        const { error: rpcErr } = await supabase.rpc("save_app_setting", { p_key: key, p_value: value });
        if (rpcErr) throw rpcErr;
      }
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["pixel-settings"] });
      queryClient.invalidateQueries({ queryKey: ["gtm-settings"] });
      queryClient.invalidateQueries({ queryKey: ["tiktok-settings"] });
      queryClient.invalidateQueries({ queryKey: ["pixel-status"] });
      queryClient.invalidateQueries({ queryKey: ["gtm-status"] });
      queryClient.invalidateQueries({ queryKey: ["tiktok-status"] });
      toast.success(t("সফলভাবে সেভ হয়েছে", "Saved successfully"));
    },
    onError: (err: any) => toast.error(t("সেভ ব্যর্থ: ", "Save failed: ") + (err?.message || "Unknown error")),
  });

  const deleteMutation = useMutation({
    mutationFn: async (key: string) => {
      const { error } = await supabase.from("app_settings").delete().eq("key", key);
      if (error) {
        const { error: rpcErr } = await supabase.rpc("delete_app_setting", { p_key: key });
        if (rpcErr) throw rpcErr;
      }
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["pixel-settings"] });
      queryClient.invalidateQueries({ queryKey: ["gtm-settings"] });
      queryClient.invalidateQueries({ queryKey: ["tiktok-settings"] });
      queryClient.invalidateQueries({ queryKey: ["pixel-status"] });
      queryClient.invalidateQueries({ queryKey: ["gtm-status"] });
      queryClient.invalidateQueries({ queryKey: ["tiktok-status"] });
      toast.success(t("ডিলিট হয়েছে", "Deleted"));
    },
    onError: (err: any) => toast.error(t("ডিলিট ব্যর্থ: ", "Delete failed: ") + (err?.message || "Unknown error")),
  });

  return { saveMutation, deleteMutation };
}

// ─── Saved row display ───
function SavedRow({
  value,
  masked,
  disabled,
  onDelete,
}: {
  value: string;
  masked?: boolean;
  disabled?: boolean;
  onDelete: () => void;
}) {
  const { t } = useLanguage();
  const display = masked && value.length > 12
    ? value.substring(0, 8) + "••••" + value.substring(value.length - 4)
    : value;
  return (
    <div className="flex items-center justify-between p-3 rounded-lg border bg-primary/5">
      <div className="flex items-center gap-2 min-w-0">
        <Badge variant="outline" className="border-primary/30 text-primary text-xs font-mono truncate max-w-[260px]">
          {display}
        </Badge>
        <Badge variant="outline" className="border-primary/30 text-primary text-xs shrink-0">
          {t("সক্রিয়", "Active")}
        </Badge>
      </div>
      <Button
        variant="ghost"
        size="icon"
        disabled={disabled}
        className="h-8 w-8 text-destructive hover:text-destructive shrink-0"
        onClick={onDelete}
        title={t("মুছে ফেলুন", "Delete")}
      >
        <Trash2 className="w-4 h-4" />
      </Button>
    </div>
  );
}

// ═══════════════════════════════════════════
// Meta Pixel & Conversions API Dialog
// ═══════════════════════════════════════════
interface DialogProps {
  open: boolean;
  onOpenChange: (v: boolean) => void;
}

export function PixelDialog({ open, onOpenChange }: DialogProps) {
  const { t } = useLanguage();
  const { saveMutation, deleteMutation } = useTrackingSave();
  const [pixelId, setPixelId] = useState("");
  const [capiToken, setCapiToken] = useState("");
  const [testEventCode, setTestEventCode] = useState("");
  const [testingCapi, setTestingCapi] = useState(false);
  const [testResult, setTestResult] = useState<MetaCapiTestResult | null>(null);

  const { data: saved, isLoading } = useQuery({
    queryKey: ["pixel-settings"],
    enabled: open,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("app_settings")
        .select("key, value")
        .in("key", ["meta_pixel_id", "meta_capi_token", "meta_test_event_code"]);
      if (error) throw error;
      const map: Record<string, string> = {};
      data?.forEach((r) => { map[r.key] = r.value; });
      return map;
    },
  });

  const savedPixel = saved?.["meta_pixel_id"] || "";
  const savedCapi = saved?.["meta_capi_token"] || "";
  const savedTestCode = saved?.["meta_test_event_code"] || "";

  const handleSavePixelId = async () => {
    const clean = pixelId.trim();
    if (!clean) {
      toast.error(t("Pixel ID দিন", "Please enter Pixel ID"));
      return;
    }
    if (!/^\d{8,20}$/.test(clean)) {
      toast.error(t("সঠিক সংখ্যাসূচক Meta Pixel ID দিন (যেমন: 1089526986992087)", "Enter numeric Meta Pixel ID (8-20 digits)"));
      return;
    }
    try {
      await saveMutation.mutateAsync({ key: "meta_pixel_id", value: clean });
      setPixelId("");
      setTestResult(null);
    } catch {
      /* toast shown by saveMutation */
    }
  };

  const handleSaveCapiToken = async () => {
    const clean = capiToken.trim();
    if (!clean) {
      toast.error(t("CAPI Token দিন", "Please enter CAPI Token"));
      return;
    }
    if (clean.length < 20) {
      toast.error(t("সঠিক Conversions API Access Token দিন", "Please enter a valid Conversions API Access Token"));
      return;
    }
    try {
      await saveMutation.mutateAsync({ key: "meta_capi_token", value: clean });
      setCapiToken("");
      setTestResult(null);
    } catch {
      /* toast shown by saveMutation */
    }
  };

  const handleSaveTestCode = async () => {
    const clean = testEventCode.trim();
    if (!clean) {
      toast.error(t("Test Event Code দিন", "Please enter Test Event Code"));
      return;
    }
    try {
      await saveMutation.mutateAsync({ key: "meta_test_event_code", value: clean });
      setTestEventCode("");
      setTestResult(null);
    } catch {
      /* toast shown by saveMutation */
    }
  };

  const handleDeleteKey = async (key: string) => {
    try {
      await deleteMutation.mutateAsync(key);
      setTestResult(null);
    } catch {
      /* toast shown by deleteMutation */
    }
  };

  const handleTestCapi = async () => {
    setTestingCapi(true);
    setTestResult(null);
    try {
      const res = await testMetaCapiConnection(testEventCode.trim() || savedTestCode || undefined);
      setTestResult(res);
      if (res.ok) {
        toast.success(
          res.test_event_sent
            ? t("Meta CAPI সংযোগ ও টেস্ট ইভেন্ট সফল হয়েছে!", "Meta CAPI connected & test event sent!")
            : t("Meta Pixel ও CAPI টোকেন যাচাই সফল হয়েছে!", "Meta Pixel & CAPI token verified!")
        );
      } else {
        toast.error(res.message || res.error || t("সংযোগ ব্যর্থ হয়েছে", "Connection failed"));
      }
    } catch (err: any) {
      const msg = err?.message || "Test request failed";
      setTestResult({ ok: false, error: msg });
      toast.error(msg);
    } finally {
      setTestingCapi(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <BarChart3 className="w-5 h-5 text-primary" />
            {t("Meta Pixel ও Conversions API", "Meta Pixel & Conversions API")}
          </DialogTitle>
          <DialogDescription>
            {t("ফেসবুক পিক্সেল ও সার্ভার-সাইড ট্র্যাকিং কনফিগারেশন (/api/meta-capi)", "Facebook Pixel & server-side tracking configuration (/api/meta-capi)")}
          </DialogDescription>
        </DialogHeader>

        {isLoading ? (
          <div className="flex justify-center py-6"><Loader2 className="w-5 h-5 animate-spin text-muted-foreground" /></div>
        ) : (
          <div className="space-y-5 pt-2">
            {/* Pixel ID */}
            <div className="space-y-2.5">
              <Label className="text-xs text-muted-foreground uppercase tracking-wider">Meta Pixel ID</Label>
              {savedPixel ? (
                <SavedRow value={savedPixel} disabled={deleteMutation.isPending} onDelete={() => void handleDeleteKey("meta_pixel_id")} />
              ) : (
                <div className="flex gap-2">
                  <Input
                    placeholder="e.g. 1089526986992087"
                    value={pixelId}
                    onChange={(e) => setPixelId(e.target.value)}
                    className="font-mono text-sm"
                  />
                  <Button size="sm" onClick={() => void handleSavePixelId()} disabled={saveMutation.isPending} className="gap-1.5 shrink-0">
                    {saveMutation.isPending ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
                    {t("সেভ", "Save")}
                  </Button>
                </div>
              )}
              <p className="text-[11px] text-muted-foreground">
                {t("Events Manager → Data Sources → Pixel → Settings → Dataset / Pixel ID (শুধু সংখ্যা)", "Events Manager → Data Sources → Pixel → Settings → Dataset / Pixel ID")}
              </p>
            </div>

            {/* Conversions API Token */}
            <div className="space-y-2.5 border-t pt-4">
              <Label className="text-xs text-muted-foreground uppercase tracking-wider">Conversions API Token</Label>
              {savedCapi ? (
                <SavedRow value={savedCapi} masked disabled={deleteMutation.isPending} onDelete={() => void handleDeleteKey("meta_capi_token")} />
              ) : (
                <div className="flex gap-2">
                  <Input
                    placeholder="EAAS..."
                    value={capiToken}
                    onChange={(e) => setCapiToken(e.target.value)}
                    className="font-mono text-xs"
                    type="password"
                  />
                  <Button size="sm" onClick={() => void handleSaveCapiToken()} disabled={saveMutation.isPending} className="gap-1.5 shrink-0">
                    {saveMutation.isPending ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
                    {t("সেভ", "Save")}
                  </Button>
                </div>
              )}
              <p className="text-[11px] text-muted-foreground">
                {t("Events Manager → Settings → Conversions API → Generate Access Token", "Events Manager → Settings → Conversions API → Generate Access Token")}
              </p>
            </div>

            {/* Test Event Code */}
            <div className="space-y-2.5 border-t pt-4">
              <Label className="text-xs text-muted-foreground uppercase tracking-wider">
                {t("Test Event Code (ঐচ্ছিক)", "Test Event Code (optional)")}
              </Label>
              {savedTestCode ? (
                <SavedRow value={savedTestCode} disabled={deleteMutation.isPending} onDelete={() => void handleDeleteKey("meta_test_event_code")} />
              ) : (
                <div className="flex gap-2">
                  <Input
                    placeholder="TEST12345"
                    value={testEventCode}
                    onChange={(e) => setTestEventCode(e.target.value)}
                    className="font-mono text-sm"
                  />
                  <Button size="sm" onClick={() => void handleSaveTestCode()} disabled={saveMutation.isPending} className="gap-1.5 shrink-0">
                    {saveMutation.isPending ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
                    {t("সেভ", "Save")}
                  </Button>
                </div>
              )}
              <p className="text-[11px] text-muted-foreground">
                {t(
                  "Events Manager → Test Events → Test Event Code। টেস্ট করার সময় সেট করুন; টেস্ট শেষে অবশ্যই ডিলিট করুন।",
                  "Events Manager → Test Events → Test Event Code. Delete when moving back to live production."
                )}
              </p>
            </div>

            {/* Live Connection Test */}
            {savedPixel && savedCapi && (
              <div className="border-t pt-4 space-y-2.5">
                <Button
                  type="button"
                  variant="outline"
                  className="w-full gap-2 border-primary/40 hover:bg-primary/5"
                  disabled={testingCapi}
                  onClick={() => void handleTestCapi()}
                >
                  {testingCapi ? <Loader2 className="w-4 h-4 animate-spin" /> : <FlaskConical className="w-4 h-4 text-primary" />}
                  {testingCapi
                    ? t("Meta সার্ভার যাচাই হচ্ছে...", "Testing Meta CAPI connection...")
                    : t("সংযোগ পরীক্ষা ও টেস্ট ইভেন্ট পাঠান", "Verify Token & Send Test Event")}
                </Button>

                {testResult && (
                  <div
                    className={`rounded-lg border p-3 text-xs space-y-1 ${
                      testResult.ok
                        ? "border-emerald-300 bg-emerald-50 text-emerald-950 dark:bg-emerald-950/30 dark:text-emerald-200 dark:border-emerald-800"
                        : "border-destructive/40 bg-destructive/10 text-destructive"
                    }`}
                  >
                    <div className="flex items-center gap-1.5 font-semibold">
                      {testResult.ok ? <CheckCircle2 className="w-4 h-4 shrink-0" /> : <AlertTriangle className="w-4 h-4 shrink-0" />}
                      {testResult.ok
                        ? t("Meta CAPI সংযোগ সচল আছে", "Meta CAPI Connection Active")
                        : t("সংযোগে সমস্যা পাওয়া গেছে", "Connection Failed")}
                    </div>
                    {testResult.pixel && (
                      <p>
                        Pixel: <strong>{testResult.pixel.name || "Verified"}</strong> ({testResult.pixel.id})
                      </p>
                    )}
                    {testResult.test_event_sent && (
                      <p>
                        {t(
                          `টেস্ট PageView ইভেন্ট পাঠানো হয়েছে (Code: ${testResult.test_event_code_used}) — Meta Test Events ট্যাবে দেখুন।`,
                          `Test PageView sent (Code: ${testResult.test_event_code_used}) — check Meta Test Events tab.`
                        )}
                      </p>
                    )}
                    {!testResult.ok && (
                      <p className="break-words">{testResult.message || testResult.error}</p>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* Instructions */}
            <div className="bg-muted/50 rounded-lg p-3 border">
              <p className="text-xs font-medium text-foreground mb-1">{t("📋 কিভাবে পাবেন?", "📋 How to get?")}</p>
              <ul className="text-xs text-muted-foreground space-y-1 list-disc list-inside">
                <li><strong>Pixel ID:</strong> {t("Events Manager → Data Sources → Pixel → Settings → Dataset/Pixel ID", "Events Manager → Data Sources → Pixel → Settings → Dataset/Pixel ID")}</li>
                <li><strong>CAPI Token:</strong> {t("Events Manager → Settings → Conversions API → Generate Access Token", "Events Manager → Settings → Conversions API → Generate Access Token")}</li>
              </ul>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

// ═══════════════════════════════════════════
// Google Tag Manager Dialog
// ═══════════════════════════════════════════
export function GtmDialog({ open, onOpenChange }: DialogProps) {
  const { t } = useLanguage();
  const { saveMutation, deleteMutation } = useTrackingSave();
  const [gtmId, setGtmId] = useState("");

  const { data: saved, isLoading } = useQuery({
    queryKey: ["gtm-settings"],
    enabled: open,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("app_settings")
        .select("key, value")
        .eq("key", "gtm_id");
      if (error) throw error;
      return data?.[0]?.value || "";
    },
  });

  const handleSaveGtm = async () => {
    const clean = gtmId.trim();
    if (!clean) {
      toast.error("GTM ID দিন");
      return;
    }
    try {
      await saveMutation.mutateAsync({ key: "gtm_id", value: clean });
      setGtmId("");
    } catch {}
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Code2 className="w-5 h-5 text-primary" />
            Google Tag Manager
          </DialogTitle>
          <DialogDescription>
            {t("GTM কন্টেইনার কনফিগারেশন", "GTM container configuration")}
          </DialogDescription>
        </DialogHeader>

        {isLoading ? (
          <div className="flex justify-center py-6"><Loader2 className="w-5 h-5 animate-spin text-muted-foreground" /></div>
        ) : (
          <div className="space-y-5 pt-2">
            <div className="space-y-2.5">
              <Label className="text-xs text-muted-foreground uppercase tracking-wider">GTM Container ID</Label>
              {saved ? (
                <SavedRow value={saved as string} disabled={deleteMutation.isPending} onDelete={() => deleteMutation.mutate("gtm_id")} />
              ) : (
                <div className="flex gap-2">
                  <Input placeholder="e.g. GTM-XXXXXXX" value={gtmId} onChange={(e) => setGtmId(e.target.value)} className="font-mono text-sm" />
                  <Button size="sm" onClick={() => void handleSaveGtm()} disabled={saveMutation.isPending} className="gap-1.5 shrink-0">
                    <Save className="w-3.5 h-3.5" />{t("সেভ", "Save")}
                  </Button>
                </div>
              )}
              <p className="text-[11px] text-muted-foreground">
                {t("tagmanager.google.com → Container → GTM-XXXXXXX আইডি কপি করুন", "tagmanager.google.com → Container → Copy GTM-XXXXXXX ID")}
              </p>
            </div>

            <div className="bg-muted/50 rounded-lg p-3 border">
              <p className="text-xs font-medium text-foreground mb-1">{t("📋 কিভাবে পাবেন?", "📋 How to get?")}</p>
              <ul className="text-xs text-muted-foreground space-y-1 list-disc list-inside">
                <li>{t("tagmanager.google.com এ লগইন করুন", "Login to tagmanager.google.com")}</li>
                <li>{t("আপনার Container সিলেক্ট করুন", "Select your Container")}</li>
                <li>{t("GTM-XXXXXXX আইডি কপি করুন", "Copy the GTM-XXXXXXX ID")}</li>
              </ul>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

// ═══════════════════════════════════════════
// TikTok Pixel & Events API Dialog
// ═══════════════════════════════════════════
export function TikTokDialog({ open, onOpenChange }: DialogProps) {
  const { t } = useLanguage();
  const { saveMutation, deleteMutation } = useTrackingSave();
  const [pixelId, setPixelId] = useState("");
  const [accessToken, setAccessToken] = useState("");

  const { data: saved, isLoading } = useQuery({
    queryKey: ["tiktok-settings"],
    enabled: open,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("app_settings")
        .select("key, value")
        .in("key", ["tiktok_pixel_id", "tiktok_access_token"]);
      if (error) throw error;
      const map: Record<string, string> = {};
      data?.forEach((r) => { map[r.key] = r.value; });
      return map;
    },
  });

  const savedPixel = saved?.["tiktok_pixel_id"] || "";
  const savedToken = saved?.["tiktok_access_token"] || "";

  const handleSaveTikTokPixel = async () => {
    const clean = pixelId.trim();
    if (!clean) {
      toast.error("Pixel ID দিন");
      return;
    }
    try {
      await saveMutation.mutateAsync({ key: "tiktok_pixel_id", value: clean });
      setPixelId("");
    } catch {}
  };

  const handleSaveTikTokToken = async () => {
    const clean = accessToken.trim();
    if (!clean) {
      toast.error("Access Token দিন");
      return;
    }
    try {
      await saveMutation.mutateAsync({ key: "tiktok_access_token", value: clean });
      setAccessToken("");
    } catch {}
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <BarChart3 className="w-5 h-5 text-primary" />
            {t("TikTok Pixel ও Events API", "TikTok Pixel & Events API")}
          </DialogTitle>
          <DialogDescription>
            {t("টিকটক পিক্সেল ও সার্ভার-সাইড ট্র্যাকিং কনফিগারেশন", "TikTok Pixel & server-side tracking configuration")}
          </DialogDescription>
        </DialogHeader>

        {isLoading ? (
          <div className="flex justify-center py-6"><Loader2 className="w-5 h-5 animate-spin text-muted-foreground" /></div>
        ) : (
          <div className="space-y-5 pt-2">
            {/* Pixel ID */}
            <div className="space-y-2.5">
              <Label className="text-xs text-muted-foreground uppercase tracking-wider">TikTok Pixel ID</Label>
              {savedPixel ? (
                <SavedRow value={savedPixel} disabled={deleteMutation.isPending} onDelete={() => deleteMutation.mutate("tiktok_pixel_id")} />
              ) : (
                <div className="flex gap-2">
                  <Input placeholder="e.g. D7TOG33C77UDOFSGE2O0" value={pixelId} onChange={(e) => setPixelId(e.target.value)} className="font-mono text-sm" />
                  <Button size="sm" onClick={() => void handleSaveTikTokPixel()} disabled={saveMutation.isPending} className="gap-1.5 shrink-0">
                    <Save className="w-3.5 h-3.5" />{t("সেভ", "Save")}
                  </Button>
                </div>
              )}
              <p className="text-[11px] text-muted-foreground">
                {t("Events Manager → Manage → আপনার Pixel → Settings → Pixel ID", "Events Manager → Manage → Your Pixel → Settings → Pixel ID")}
              </p>
            </div>

            {/* Access Token */}
            <div className="space-y-2.5 border-t pt-4">
              <Label className="text-xs text-muted-foreground uppercase tracking-wider">Events API Access Token</Label>
              {savedToken ? (
                <SavedRow value={savedToken} masked disabled={deleteMutation.isPending} onDelete={() => deleteMutation.mutate("tiktok_access_token")} />
              ) : (
                <div className="flex gap-2">
                  <Input placeholder="Access Token..." value={accessToken} onChange={(e) => setAccessToken(e.target.value)} className="font-mono text-xs" type="password" />
                  <Button size="sm" onClick={() => void handleSaveTikTokToken()} disabled={saveMutation.isPending} className="gap-1.5 shrink-0">
                    <Save className="w-3.5 h-3.5" />{t("সেভ", "Save")}
                  </Button>
                </div>
              )}
              <p className="text-[11px] text-muted-foreground">
                {t("Events Manager → Pixel → Settings → Events API → Generate Access Token", "Events Manager → Pixel → Settings → Events API → Generate Access Token")}
              </p>
            </div>

            <div className="bg-muted/50 rounded-lg p-3 border">
              <p className="text-xs font-medium text-foreground mb-1">{t("📋 কিভাবে পাবেন?", "📋 How to get?")}</p>
              <ul className="text-xs text-muted-foreground space-y-1 list-disc list-inside">
                <li><strong>Pixel ID:</strong> {t("TikTok Events Manager → Web Events → Pixel → Settings", "TikTok Events Manager → Web Events → Pixel → Settings")}</li>
                <li><strong>Access Token:</strong> {t("একই Settings পেজ → Events API → Generate Access Token", "Same Settings page → Events API → Generate Access Token")}</li>
              </ul>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
