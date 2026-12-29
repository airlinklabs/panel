-- Memory and CPU have no overbooking limit unless one is set. Until now 0 was the default and not a choice.
update nodes set overallocate = overallocate - 'memory' where overallocate->>'memory' = '0';
update nodes set overallocate = overallocate - 'cpu' where overallocate->>'cpu' = '0';
