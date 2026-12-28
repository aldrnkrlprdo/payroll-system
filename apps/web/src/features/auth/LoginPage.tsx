import { zodResolver } from '@hookform/resolvers/zod';
import { Alert, Button, PasswordInput, Stack, TextInput } from '@mantine/core';
import { LoginInput } from '@payroll/shared';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { useAuth } from '../../lib/auth';

export function LoginPage() {
  const { login } = useAuth();
  const [error, setError] = useState<string | null>(null);
  const form = useForm<LoginInput>({ resolver: zodResolver(LoginInput), defaultValues: { username: '', password: '' } });

  const onSubmit = form.handleSubmit(async (values) => {
    setError(null);
    try {
      await login(values);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sign-in failed');
    }
  });

  return (
    <div className="login">
      <form className="login__card" onSubmit={onSubmit} noValidate>
        <div className="brand brand--center">
          <img className="brand__logo" src="/icon-192.png" alt="" width={64} height={64} />
          <span className="brand__text">Payroll System</span>
        </div>
        <h1 className="login__title">Sign in</h1>
        <p className="login__intro">Payroll, billing and collections back office.</p>
        <Stack gap="sm">
          {error && (
            <Alert color="red" variant="light">
              {error}
            </Alert>
          )}
          <TextInput label="Username" autoComplete="username" autoFocus {...form.register('username')} error={form.formState.errors.username?.message} />
          <PasswordInput label="Password" autoComplete="current-password" {...form.register('password')} error={form.formState.errors.password?.message} />
          <Button type="submit" loading={form.formState.isSubmitting} fullWidth mt="xs">
            Sign in
          </Button>
        </Stack>
        <p className="login__foot">Authorized personnel only. Access is logged.</p>
      </form>
    </div>
  );
}
