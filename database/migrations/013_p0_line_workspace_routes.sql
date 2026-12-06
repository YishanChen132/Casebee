SET LOCAL lock_timeout = '5s';

-- Existing foreign keys validate IDs independently. Require the linked records
-- to belong to the inbox row's workspace on new writes, without scanning old rows.
ALTER POLICY workspace_isolation_line_webhook_events ON public.line_webhook_events
WITH CHECK (
  workspace_id = current_setting('casebee.workspace_id', true)
  AND EXISTS (
    SELECT 1 FROM public.platform_connections AS connection
    WHERE connection.id = line_webhook_events.connection_id
      AND connection.workspace_id = line_webhook_events.workspace_id
      AND connection.platform = 'LINE'
  )
  AND (message_id IS NULL OR EXISTS (
    SELECT 1 FROM public.messages AS message
    WHERE message.id = line_webhook_events.message_id
      AND message.workspace_id = line_webhook_events.workspace_id
      AND message.connection_id = line_webhook_events.connection_id
  ))
);

-- Webhooks arrive before any workspace is known. Grant execution on these functions
-- separately from migration ownership, keeping the global routing table private.
CREATE FUNCTION public.lookup_line_webhook_route(destination text)
RETURNS TABLE (connection_id text, workspace_id text, channel_secret_encrypted text, active boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT route.connection_id, route.workspace_id, route.channel_secret_encrypted, route.active
  FROM public.integration_connection_routes AS route
  WHERE route.provider = 'LINE' AND route.external_account_subject = destination
    AND route.channel_secret_encrypted IS NOT NULL
$$;

CREATE FUNCTION public.update_line_webhook_route(connection text, destination text, operation text)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  workspace text := NULLIF(current_setting('casebee.workspace_id', true), '');
  secret text;
  channel_id text;
BEGIN
  SELECT c.channel_secret_encrypted, c.provider_account_subject INTO secret, channel_id
  FROM public.platform_connections AS c
  WHERE c.id = connection AND c.workspace_id = workspace AND c.platform = 'LINE'
    AND c.account_email = destination AND c.disabled_at IS NULL;

  IF secret IS NULL OR destination !~ '^U[0-9a-f]{32}$' THEN
    RETURN false;
  END IF;

  IF operation = 'register' THEN
    -- Older registrations keyed their own route by Channel ID. Move only that
    -- exact route and leave all other workspaces' reservations in place.
    IF EXISTS (
      SELECT 1 FROM public.integration_connection_routes AS route
      WHERE route.connection_id = connection AND route.provider = 'LINE'
        AND route.external_account_subject = channel_id AND route.workspace_id = workspace
    ) THEN
      UPDATE public.integration_connection_routes AS route
      SET external_account_subject = destination, channel_secret_encrypted = secret, active = false
      WHERE route.connection_id = connection AND route.provider = 'LINE'
        AND route.external_account_subject = channel_id AND route.workspace_id = workspace
        AND NOT EXISTS (
          SELECT 1 FROM public.integration_connection_routes AS claimed
          WHERE claimed.provider = 'LINE' AND claimed.external_account_subject = destination
        );
      RETURN FOUND;
    END IF;

    INSERT INTO public.integration_connection_routes AS route
      (connection_id, provider, external_account_subject, workspace_id, channel_secret_encrypted, active)
    VALUES (connection, 'LINE', destination, workspace, secret, false)
    ON CONFLICT (provider, external_account_subject) DO UPDATE
      SET channel_secret_encrypted = EXCLUDED.channel_secret_encrypted, active = false
      WHERE route.connection_id = EXCLUDED.connection_id AND route.workspace_id = EXCLUDED.workspace_id;
  ELSIF operation = 'verify' THEN
    UPDATE public.integration_connection_routes AS route SET active = true
    WHERE route.connection_id = connection AND route.provider = 'LINE'
      AND route.external_account_subject = destination AND route.workspace_id = workspace
      AND route.channel_secret_encrypted = secret;
  ELSIF operation = 'disconnect' THEN
    UPDATE public.integration_connection_routes AS route SET channel_secret_encrypted = NULL, active = false
    WHERE route.connection_id = connection AND route.provider = 'LINE'
      AND route.external_account_subject IN (destination, channel_id) AND route.workspace_id = workspace;
  ELSE
    RETURN false;
  END IF;
  RETURN FOUND;
END
$$;

REVOKE ALL ON FUNCTION public.lookup_line_webhook_route(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.update_line_webhook_route(text, text, text) FROM PUBLIC;
