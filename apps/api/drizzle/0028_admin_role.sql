-- ADR-0016 Amendment 1, part B: the admin role. Expand only: a new value of member_role; no row changes.
ALTER TYPE "public"."member_role" ADD VALUE 'admin';