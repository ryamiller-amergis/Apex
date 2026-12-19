-- Up Migration: update Apex GitHub owner from ryamiller-amergis to amergis-is after repo transfer

UPDATE project_skill_settings
SET skill_repo = 'amergis-is/Apex'
WHERE skill_repo = 'ryamiller-amergis/Apex';

UPDATE brainstorm_repositories
SET clone_url = REPLACE(clone_url, 'github.com/ryamiller-amergis/Apex', 'github.com/amergis-is/Apex')
WHERE clone_url ILIKE '%github.com/ryamiller-amergis/Apex%';

-- Down Migration

UPDATE project_skill_settings
SET skill_repo = 'ryamiller-amergis/Apex'
WHERE skill_repo = 'amergis-is/Apex';

UPDATE brainstorm_repositories
SET clone_url = REPLACE(clone_url, 'github.com/amergis-is/Apex', 'github.com/ryamiller-amergis/Apex')
WHERE clone_url ILIKE '%github.com/amergis-is/Apex%';
