import { describe, expect, it, beforeEach } from '@jest/globals'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

jest.mock('@/lib/services/userAdminService', () => ({
  userAdminService: {
    list: jest.fn(),
    update: jest.fn(),
  },
}))

jest.mock('@/lib/stores/authStore', () => ({ useAuthStore: jest.fn() }))

import { userAdminService } from '@/lib/services/userAdminService'
import { useAuthStore } from '@/lib/stores/authStore'
import UsuariosAdminPage from '../page'

const mockList = userAdminService.list as jest.Mock
const mockUpdate = userAdminService.update as jest.Mock
const mockUseAuthStore = useAuthStore as unknown as jest.Mock

function account(id: number, email: string, extra: object = {}) {
  return {
    id, email, first_name: '', last_name: '', role: 'admin', is_staff: true, is_superuser: false,
    is_active: true, email_verified: true, date_joined: '2026-10-02T00:00:00Z', ...extra,
  }
}

const MAIN = account(1, 'main@mimittos.com', { is_superuser: true })
const TEAM = account(2, 'team@mimittos.com')
const CUSTOMER = account(3, 'customer@mimittos.com', { role: 'customer', is_staff: false })

function signInAs(user: { id: number } | null) {
  mockUseAuthStore.mockImplementation((select: (state: object) => unknown) => select({ user }))
}

describe('UsuariosAdminPage', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    mockList.mockResolvedValue([])
    signInAs(MAIN)
  })

  it('renders the Usuarios h1 heading', async () => {
    render(<UsuariosAdminPage />)

    await screen.findByRole('table')

    // Falla si la página administrativa deja de identificar el recurso que gestiona.
    expect(screen.getByRole('heading', { level: 1, name: 'Usuarios' })).toBeInTheDocument()
  })

  it('renders user count text after data loads', async () => {
    render(<UsuariosAdminPage />)

    // Falla si la respuesta de usuarios no actualiza el total visible del listado.
    expect(await screen.findByText('Cuentas registradas — 0 usuario(s)')).toBeInTheDocument()
  })

  it('displays the eligibility label assigned to each user', async () => {
    mockList.mockResolvedValue([
      {
        id: 1,
        email: 'inactive@mimittos.com',
        first_name: 'Sofía',
        last_name: 'Martínez',
        role: 'customer',
        is_staff: false,
        is_active: false,
        email_verified: true,
        date_joined: '2026-10-02T00:00:00Z',
      },
      {
        id: 2,
        email: 'pending@mimittos.com',
        first_name: 'Carlos',
        last_name: 'Pérez',
        role: 'customer',
        is_staff: false,
        is_active: true,
        email_verified: false,
        date_joined: '2026-10-02T00:00:00Z',
      },
      {
        id: 3,
        email: 'active@mimittos.com',
        first_name: 'Elena',
        last_name: 'Gómez',
        role: 'customer',
        is_staff: false,
        is_active: true,
        email_verified: true,
        date_joined: '2026-10-02T00:00:00Z',
      },
    ])

    render(<UsuariosAdminPage />)

    const inactiveRow = await screen.findByRole('row', { name: /inactive@mimittos\.com/i })
    const pendingRow = screen.getByRole('row', { name: /pending@mimittos\.com/i })
    const activeRow = screen.getByRole('row', { name: /^active@mimittos\.com\b/i })

    // Falla si el listado deja de distinguir cuentas activas, pendientes o inactivas.
    expect(within(inactiveRow).getByText('Inactivo')).toBeInTheDocument()
    expect(within(pendingRow).getByText('Correo pendiente')).toBeInTheDocument()
    expect(within(activeRow).getByText('Activo')).toBeInTheDocument()
  })

  it('lets the main account give access to another one', async () => {
    mockList.mockResolvedValue([MAIN, TEAM, CUSTOMER])
    mockUpdate.mockResolvedValue({ ...CUSTOMER, role: 'admin', is_staff: true })
    render(<UsuariosAdminPage />)

    const row = await screen.findByRole('row', { name: /customer@mimittos\.com/ })
    await userEvent.click(within(row).getByRole('button', { name: 'Hacer admin' }))

    // Falla si la cuenta principal pierde los botones, o si dan otro permiso que el que dicen.
    expect(mockUpdate).toHaveBeenCalledWith(3, { role: 'admin', is_staff: true })
    expect(await within(row).findByRole('button', { name: 'Hacer cliente' })).toBeInTheDocument()
  })

  it('offers no button on the own row of the main account', async () => {
    mockList.mockResolvedValue([MAIN, TEAM])
    render(<UsuariosAdminPage />)

    const own = await screen.findByRole('row', { name: /main@mimittos\.com/ })

    // Falla si la cuenta principal puede quitarse el acceso con 1 toque.
    expect(within(own).queryAllByRole('button')).toHaveLength(0)
    expect(within(screen.getByRole('row', { name: /team@mimittos\.com/ })).getAllByRole('button')).toHaveLength(2)
  })

  it('shows the list without actions to the rest of the team', async () => {
    signInAs(TEAM)
    mockList.mockResolvedValue([MAIN, TEAM, CUSTOMER])
    render(<UsuariosAdminPage />)

    // Falla si alguien del equipo deja de ver las cuentas, o ve botones que el servidor le va a negar.
    expect(await screen.findByRole('row', { name: /customer@mimittos\.com/ })).toHaveTextContent('Cliente')
    expect(screen.getAllByRole('columnheader').map((header) => header.textContent)).toEqual([
      'Email', 'Nombre', 'Rol', 'Estado', 'Fecha registro',
    ])
    expect(screen.queryAllByRole('button')).toHaveLength(0)
  })
})
