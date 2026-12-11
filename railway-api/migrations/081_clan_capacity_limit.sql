UPDATE clans SET max_members = LEAST(15, GREATEST(5, max_members))
WHERE max_members NOT BETWEEN 5 AND 15;

ALTER TABLE clans ADD CONSTRAINT clans_capacity_limit CHECK (max_members BETWEEN 5 AND 15);
