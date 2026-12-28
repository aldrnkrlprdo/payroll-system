import { zodResolver } from '@hookform/resolvers/zod';
import { Badge, Button, Group, Modal, Paper, PasswordInput, Select, Table, Text, TextInput, Title } from '@mantine/core';
import { useDisclosure } from '@mantine/hooks';
import { modals } from '@mantine/modals';
import { PASSWORD_MIN_LENGTH, Role, ROLE_LABELS, UserEditInput, UserInput } from '@payroll/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { SortTh, TablePager, useTable } from '../../components/DataTable';
import { RowActions } from '../../components/RowActions';
import { api, del, patch, post } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { handleSaveError, notifyError, notifySaved } from '../../lib/forms';
import { EmployeePicker } from '../../components/EmployeePicker';
import { InfoLabel } from '../../components/InfoLabel';
import type { z } from 'zod';

interface User {
  id: number;
  username: string;
  fullName: string;
  role: Role;
  isActive: boolean;
  lastLoginAt: string | null;
  employeeId: number | null;
  employee: { employeeNo: string | null; lastName: string; firstName: string } | null;
}

const employeeName = (e: NonNullable<User['employee']>) => `${e.lastName}, ${e.firstName}${e.employeeNo ? ` · ${e.employeeNo}` : ''}`;

const roleOptions = Role.options.map((r) => ({ value: r, label: ROLE_LABELS[r] }));

function UserEditForm({ user, isMe, onDone }: { user: User; isMe: boolean; onDone: () => void }) {
  const queryClient = useQueryClient();
  const form = useForm<z.input<typeof UserEditInput>, unknown, UserEditInput>({ resolver: zodResolver(UserEditInput), defaultValues: { fullName: user.fullName, role: user.role, employeeId: user.employeeId } });
  const save = useMutation({
    mutationFn: (v: UserEditInput) => patch<User>(`/users/${user.id}`, v),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['users'] });
      notifySaved('User updated');
      onDone();
    },
    onError: (err) => handleSaveError(err, form.setError),
  });
  return (
    <form onSubmit={form.handleSubmit((v) => save.mutate(v))} noValidate>
      <TextInput label="Full name" withAsterisk {...form.register('fullName')} error={form.formState.errors.fullName?.message} />
      <Controller
        control={form.control}
        name="role"
        render={({ field }) => (
          <Select
            mt="sm"
            label={<InfoLabel label="Role" info={isMe ? "You can't change your own role" : 'Changing the role signs the user out'} />}
            allowDeselect={false}
            disabled={isMe}
            data={roleOptions}
            value={field.value}
            onChange={field.onChange}
          />
        )}
      />
      <Controller
        control={form.control}
        name="employeeId"
        render={({ field, fieldState }) => (
          <EmployeePicker
            mt="sm"
            clearable
            label={<InfoLabel label="Employee" info="The employee this account belongs to. They enter their own DTR on DTR Entry. Changing it signs the user out." />}
            initialLabel={user.employee ? employeeName(user.employee) : undefined}
            value={field.value ?? null}
            onChange={field.onChange}
            error={fieldState.error?.message}
          />
        )}
      />
      <Group justify="flex-end" mt="md">
        <Button type="submit" loading={save.isPending}>
          Save
        </Button>
      </Group>
    </form>
  );
}

export function UsersPage() {
  const queryClient = useQueryClient();
  const { user: me } = useAuth();
  const [createOpen, create] = useDisclosure();
  const [editing, setEditing] = useState<User | null>(null);
  const [resetFor, setResetFor] = useState<User | null>(null);
  const [newPassword, setNewPassword] = useState('');
  const users = useQuery({ queryKey: ['users'], queryFn: () => api<User[]>('/users') });
  const table = useTable(
    users.data,
    { name: (u) => u.fullName, username: (u) => u.username, role: (u) => ROLE_LABELS[u.role], employee: (u) => (u.employee ? employeeName(u.employee) : null), lastLogin: (u) => u.lastLoginAt, status: (u) => (u.isActive ? 'Active' : 'Inactive') },
    { by: 'name', dir: 'asc' },
  );
  const remove = useMutation({
    mutationFn: (id: number) => del(`/users/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['users'] });
      notifySaved('User deleted');
    },
    onError: notifyError,
  });

  const form = useForm<z.input<typeof UserInput>, unknown, UserInput>({
    resolver: zodResolver(UserInput),
    defaultValues: { username: '', fullName: '', role: 'PAYROLL_OFFICER', password: '', employeeId: null },
  });

  const refresh = () => queryClient.invalidateQueries({ queryKey: ['users'] });
  const createUser = useMutation({
    mutationFn: (v: UserInput) => post<User>('/users', v),
    onSuccess: () => {
      refresh();
      notifySaved('User created');
      form.reset();
      create.close();
    },
    onError: (err) => handleSaveError(err, form.setError),
  });
  const update = useMutation({
    mutationFn: ({ id, ...data }: { id: number; role?: Role; isActive?: boolean; password?: string }) => patch<User>(`/users/${id}`, data),
    onSuccess: () => {
      refresh();
      notifySaved('User updated');
    },
    onError: (err) => handleSaveError(err),
  });

  const toggleActive = (u: User) =>
    modals.openConfirmModal({
      title: u.isActive ? 'Deactivate user' : 'Reactivate user',
      children: <Text size="sm">{u.isActive ? `${u.fullName} will be signed out and can no longer sign in.` : `${u.fullName} will be able to sign in again.`}</Text>,
      labels: { confirm: u.isActive ? 'Deactivate' : 'Reactivate', cancel: 'Cancel' },
      confirmProps: { color: u.isActive ? 'red' : undefined },
      onConfirm: () => update.mutate({ id: u.id, isActive: !u.isActive }),
    });

  return (
    <>
      <Group justify="space-between" mb="md">
        <Title order={3}>Users</Title>
        <Button onClick={create.open}>New user</Button>
      </Group>
      <Paper withBorder p="md">
        <Table.ScrollContainer minWidth={640}>
          <Table verticalSpacing="xs">
            <Table.Thead>
              <Table.Tr>
                <SortTh by="name" {...table.sortProps}>
                  Name
                </SortTh>
                <SortTh by="username" {...table.sortProps}>
                  Username
                </SortTh>
                <SortTh by="role" {...table.sortProps}>
                  Role
                </SortTh>
                <SortTh by="employee" {...table.sortProps}>
                  Employee
                </SortTh>
                <SortTh by="lastLogin" {...table.sortProps}>
                  Last sign-in
                </SortTh>
                <SortTh by="status" {...table.sortProps}>
                  Status
                </SortTh>
                <Table.Th />
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {table.rows.map((u) => (
                <Table.Tr key={u.id}>
                  <Table.Td fw={500}>{u.fullName}</Table.Td>
                  <Table.Td>{u.username}</Table.Td>
                  <Table.Td>{ROLE_LABELS[u.role]}</Table.Td>
                  <Table.Td>{u.employee ? employeeName(u.employee) : '—'}</Table.Td>
                  <Table.Td>{u.lastLoginAt ? new Date(u.lastLoginAt).toLocaleString('en-PH') : 'Never'}</Table.Td>
                  <Table.Td>
                    <Badge variant="light" color={u.isActive ? 'green' : 'gray'}>
                      {u.isActive ? 'Active' : 'Inactive'}
                    </Badge>
                  </Table.Td>
                  <Table.Td>
                    <Group gap={4} justify="flex-end" wrap="nowrap">
                      <Button size="compact-xs" variant="subtle" onClick={() => setResetFor(u)}>
                        Reset password
                      </Button>
                      {u.id !== me?.id && (
                        <Button size="compact-xs" variant="subtle" color={u.isActive ? 'red' : undefined} onClick={() => toggleActive(u)}>
                          {u.isActive ? 'Deactivate' : 'Reactivate'}
                        </Button>
                      )}
                      <RowActions
                        edit={{ label: 'Edit user', onClick: () => setEditing(u) }}
                        remove={{
                          label: 'Delete user',
                          onClick: () => remove.mutate(u.id),
                          disabled: u.id === me?.id ? "You can't delete your own account" : u.lastLoginAt && 'This user has signed in, so the audit log refers to them. Deactivate them instead.',
                          confirm: {
                            title: 'Delete user',
                            message: `Delete ${u.fullName} (${u.username})? Only an account that was never used can be deleted.`,
                          },
                        }}
                      />
                    </Group>
                  </Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        </Table.ScrollContainer>
        <TablePager {...table.pagerProps} noun="user" />
      </Paper>

      <Modal opened={createOpen} onClose={create.close} title="New user">
        <form onSubmit={form.handleSubmit((v) => createUser.mutate(v))} noValidate>
          <TextInput label="Full name" withAsterisk {...form.register('fullName')} error={form.formState.errors.fullName?.message} />
          <TextInput mt="sm" label="Username" withAsterisk {...form.register('username')} error={form.formState.errors.username?.message} />
          <Controller
            control={form.control}
            name="role"
            render={({ field }) => <Select mt="sm" label="Role" allowDeselect={false} data={roleOptions} value={field.value} onChange={field.onChange} />}
          />
          <Controller
            control={form.control}
            name="employeeId"
            render={({ field, fieldState }) => (
              <EmployeePicker
                mt="sm"
                clearable
                label={<InfoLabel label="Employee" info="The employee this account belongs to. They enter their own DTR on DTR Entry." />}
                value={field.value ?? null}
                onChange={field.onChange}
                error={fieldState.error?.message}
              />
            )}
          />
          <PasswordInput
            mt="sm"
            label={<InfoLabel label="Temporary password" info={`At least ${PASSWORD_MIN_LENGTH} characters`} />}
            withAsterisk
            {...form.register('password')}
            error={form.formState.errors.password?.message}
          />
          <Group justify="flex-end" mt="md">
            <Button type="submit" loading={createUser.isPending}>
              Create user
            </Button>
          </Group>
        </form>
      </Modal>

      <Modal opened={editing !== null} onClose={() => setEditing(null)} title="Edit user">
        {editing && <UserEditForm user={editing} isMe={editing.id === me?.id} onDone={() => setEditing(null)} />}
      </Modal>

      <Modal opened={resetFor !== null} onClose={() => setResetFor(null)} title={`Reset password · ${resetFor?.fullName ?? ''}`}>
        <PasswordInput
          label={<InfoLabel label="New password" info={`At least ${PASSWORD_MIN_LENGTH} characters. The user is signed out everywhere.`} />}
          value={newPassword}
          onChange={(e) => setNewPassword(e.currentTarget.value)}
        />
        <Group justify="flex-end" mt="md">
          <Button
            disabled={newPassword.length < PASSWORD_MIN_LENGTH}
            loading={update.isPending}
            onClick={() =>
              resetFor &&
              update.mutate(
                { id: resetFor.id, password: newPassword },
                {
                  onSuccess: () => {
                    setResetFor(null);
                    setNewPassword('');
                  },
                },
              )
            }
          >
            Reset password
          </Button>
        </Group>
      </Modal>
    </>
  );
}
