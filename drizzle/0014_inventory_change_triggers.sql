-- 0.9.7 inventory API: a printer's OU assignments and per-PC overrides are part of what GET /api/v1/printers shows, so
-- any insert, update or delete of those rows marks the printer changed (printers.inventory_changed_at), whichever code
-- path made it (admin UI, bulk CLI, printer form). A printer that is itself being deleted has no row left to update.
CREATE OR REPLACE FUNCTION spoolfree_inventory_touch() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' OR TG_OP = 'UPDATE' THEN
    UPDATE printers SET inventory_changed_at = now() WHERE id = OLD.printer_id;
  END IF;
  IF TG_OP = 'INSERT' OR (TG_OP = 'UPDATE' AND NEW.printer_id IS DISTINCT FROM OLD.printer_id) THEN
    UPDATE printers SET inventory_changed_at = now() WHERE id = NEW.printer_id;
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE TRIGGER ou_assignments_inventory_touch AFTER INSERT OR UPDATE OR DELETE ON ou_assignments
  FOR EACH ROW EXECUTE FUNCTION spoolfree_inventory_touch();
--> statement-breakpoint
CREATE TRIGGER computer_overrides_inventory_touch AFTER INSERT OR UPDATE OR DELETE ON computer_overrides
  FOR EACH ROW EXECUTE FUNCTION spoolfree_inventory_touch();
