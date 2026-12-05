-- Voice everywhere (plan STI): the computer a paired desktop app runs on, set by PUT /api/devices/self.
ALTER TABLE devices ADD COLUMN hub_device TEXT;
