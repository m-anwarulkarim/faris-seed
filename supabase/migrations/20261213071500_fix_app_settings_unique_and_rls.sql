-- Ensure app_settings.key is unique so ON CONFLICT (key) / upsert work reliably
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'public.app_settings'::regclass
      AND conname = 'app_settings_key_unique'
  ) THEN
    ALTER TABLE public.app_settings
      ADD CONSTRAINT app_settings_key_unique UNIQUE (key);
  END IF;
END $$;

-- Helper to identify admins / moderators cleanly in RLS and RPCs
CREATE OR REPLACE FUNCTION public.is_admin_or_moderator()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    lower(coalesce(auth.jwt() ->> 'email', '')) IN ('dev.anwarul@gmail.com', 'amdadulislammilon9@gmail.com')
    OR EXISTS (
      SELECT 1
      FROM public.user_roles ur
      WHERE ur.user_id = auth.uid()
        AND ur.role::text IN ('admin', 'moderator')
    );
$$;

-- Restrict save_app_setting / delete_app_setting RPCs to admins / moderators / service_role
CREATE OR REPLACE FUNCTION public.save_app_setting(p_key text, p_value text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT (
    current_user IN ('postgres', 'service_role')
    OR public.is_admin_or_moderator()
  ) THEN
    RAISE EXCEPTION 'Unauthorized: admin access required';
  END IF;

  INSERT INTO public.app_settings (key, value, updated_at)
  VALUES (p_key, p_value, NOW())
  ON CONFLICT (key)
  DO UPDATE SET value = EXCLUDED.value, updated_at = NOW();
END;
$$;

CREATE OR REPLACE FUNCTION public.delete_app_setting(p_key text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT (
    current_user IN ('postgres', 'service_role')
    OR public.is_admin_or_moderator()
  ) THEN
    RAISE EXCEPTION 'Unauthorized: admin access required';
  END IF;

  DELETE FROM public.app_settings WHERE key = p_key;
END;
$$;

REVOKE ALL ON FUNCTION public.save_app_setting(text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_app_setting(text, text) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.delete_app_setting(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.delete_app_setting(text) TO authenticated, service_role;

-- Enable Row Level Security on app_settings
ALTER TABLE public.app_settings ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Public can read safe storefront settings" ON public.app_settings;
CREATE POLICY "Public can read safe storefront settings"
  ON public.app_settings
  FOR SELECT
  USING (
    key = ANY (ARRAY[
      'meta_pixel_id',
      'gtm_id',
      'tiktok_pixel_id',
      'delivery_tiers',
      'delivery_tiers_enabled',
      'dhaka_delivery_charges',
      'thankyou_offers',
      'footer_config',
      'contact_page_config',
      'review_qa_settings',
      'order_cooldown_minutes',
      'floating_buttons',
      'theme_settings',
      'cursor_settings',
      'header_menus'
    ])
  );

DROP POLICY IF EXISTS "Admins can manage all app_settings" ON public.app_settings;
CREATE POLICY "Admins can manage all app_settings"
  ON public.app_settings
  FOR ALL
  TO authenticated
  USING (public.is_admin_or_moderator())
  WITH CHECK (public.is_admin_or_moderator());
