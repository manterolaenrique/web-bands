import {expect, test, type Locator, type Page} from '@playwright/test'

import {loadE2EFixture} from './fixture'

const fixtureState = loadE2EFixture()
const fixture = fixtureState.ready ? fixtureState.fixture : null

async function login(page: Page) {
  if (!fixture) {
    throw new Error(fixtureState.reason)
  }

  await loginAs(page, fixture.email, fixture.password)
}

function getVisibleLoginSurface(page: Page) {
  return page.locator('.mobile-auth-screen:visible, .auth-card:visible').first()
}

async function loginAs(page: Page, email: string, password: string) {
  await page.goto('/login')
  const loginSurface = getVisibleLoginSurface(page)
  await loginSurface.getByLabel('Email').fill(email)
  await loginSurface.getByLabel('Password').fill(password)
  await loginSurface.getByRole('button', {name: 'Entrar'}).click()
  await expect(page).toHaveURL(/\/dashboard$/)
}

function getDesktopBandSurface(page: Page, bandName: string) {
  return page.locator('.dashboard-band-row, article.dashboard-card').filter({hasText: bandName}).first()
}

type SiteEditorSection = 'general' | 'images' | 'bio' | 'members' | 'social' | 'shows' | 'preview'

function getWorkspaceNav(page: Page) {
  return page.getByRole('navigation', {name: 'Navegacion del workspace de banda'})
}

// "Abrir banda" (app/dashboard/page.tsx) lleva al resumen del workspace, no al editor.
async function openBandWorkspace(page: Page, bandSurface: Locator, bandId: string) {
  await bandSurface.getByRole('link', {name: 'Abrir banda'}).click()
  await expect(page).toHaveURL(new RegExp(`/dashboard/bands/${bandId}$`))
  await expect(getWorkspaceNav(page)).toBeVisible()
}

// El editor ya no es un formulario unico: Sitio publico -> tarjeta de seccion -> /dashboard/bands/[id]/[section].
async function openSiteSection(page: Page, bandId: string, section: SiteEditorSection) {
  await getWorkspaceNav(page).getByRole('link', {name: 'Sitio publico', exact: true}).click()
  await expect(page).toHaveURL(new RegExp(`/dashboard/bands/${bandId}/site$`))
  await page.locator(`a.band-workspace-card[href="/dashboard/bands/${bandId}/${section}"]`).click()
  await expect(page).toHaveURL(new RegExp(`/dashboard/bands/${bandId}/${section}$`))
  await expect(page.locator(`form.editor-workspace[data-editor-route-section="${section}"]`)).toBeVisible()
}

async function saveSiteEditor(page: Page, bandId: string) {
  const saveButton = page.locator('.editor-savebar').getByRole('button', {name: 'Guardar cambios'})
  await expect(saveButton).toBeEnabled()
  const saveResponsePromise = page.waitForResponse(
    (response) => response.url().includes(`/api/bands/${bandId}`) && response.request().method() === 'PATCH'
  )
  await saveButton.click()
  const saveResponse = await saveResponsePromise
  const saveBody = await saveResponse.json().catch(() => ({}))
  expect(saveResponse.status(), JSON.stringify(saveBody)).toBe(200)
  await expect(page.getByText('Cambios guardados. La pagina publica ya esta sincronizada.')).toBeVisible()
}

async function ensureArrayItem(page: Page, addButtonName: string, selector: string) {
  if ((await page.locator(selector).count()) === 0) {
    await page.getByRole('button', {name: addButtonName}).click()
  }
}

async function fillAllMatching(page: Page, selector: string, createValue: (index: number) => string) {
  const locator = page.locator(selector)
  const count = await locator.count()

  for (let index = 0; index < count; index += 1) {
    await locator.nth(index).fill(createValue(index))
  }
}

function createUploadFile(name: string, color: 'red' | 'green') {
  const payload =
    color === 'red'
      ? 'iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAYAAACp8Z5+AAAAAXNSR0IArs4c6QAAAARnQU1BAACxjwv8YQUAAAAJcEhZcwAADsMAAA7DAcdvqGQAAAASSURBVBhXY7imofEfGTOQLgAAi0giUdqFnesAAAAASUVORK5CYII='
      : 'iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAYAAACp8Z5+AAAAAXNSR0IArs4c6QAAAARnQU1BAACxjwv8YQUAAAAJcEhZcwAADsMAAA7DAcdvqGQAAAASSURBVBhXY9Ca6/IfGTOQLgAARJAgoQRi7i0AAAAASUVORK5CYII='

  return {
    name,
    mimeType: 'image/png',
    buffer: Buffer.from(payload, 'base64'),
  }
}

test('owner can edit their band and see the public update', async ({page}) => {
  test.skip(!fixture, fixtureState.ready ? undefined : fixtureState.reason)
  // Guarda contenido en Sanity: en E2E local Sanity es solo lectura (sin escritura a producción).
  test.skip(Boolean(fixture) && !fixture?.sanityWritable, 'Requiere escritura en Sanity: no disponible en E2E local.')

  if (!fixture) {
    return
  }

  const runId = Date.now().toString().slice(-6)
  const heroTitle = `Codex E2E Hero ${runId}`
  const aboutContent =
    `Contenido actualizado por Playwright para verificar el flujo autenticado de dashboard a pagina publica. ${runId}`
  const memberName = `Integrante Codex ${runId}`
  const memberInstrument = 'Sintetizador'
  const timelineTitle = `Cronologia Codex ${runId}`
  const timelineDescription = `Linea de tiempo actualizada desde el dashboard privado. ${runId}`
  const timelineEventName = `Primer lanzamiento ${runId}`
  const listenDescription = `Escuchanos en todas las plataformas desde esta prueba E2E. ${runId}`
  const youtubeVideoTitle = `Video Codex ${runId}`
  const spotifyPlaylistTitle = `Playlist Codex ${runId}`
  const spotifyProfileUrl = 'https://open.spotify.com/artist/4NHQUGzhtTLFvgF5SZesLK'
  const contactEmail = `booking-${runId}@webbands.dev`
  const contactLocation = 'Buenos Aires, Argentina'
  const contactTwitter = `https://x.com/webbands_${runId}`
  const featuredTitle = `Lanzamiento QA ${runId}`
  const featuredEyebrow = 'Release activo'
  const featuredDescription = `Bloque principal actualizado para verificar persistencia completa. ${runId}`
  const featuredSpotifyUrl = 'https://open.spotify.com/track/e2e-track-123'
  const showVenue = 'Teatro QA'
  const showLocation = 'La Plata'
  const galleryCaption = `Archivo visual QA ${runId}`
  const seoTitle = `QA Band SEO ${runId}`
  const seoDescription = `Metadata SEO actualizada desde Playwright. ${runId}`
  const seoKeywords = 'metal argentino, doom, directo en vivo'
  const primaryColor = '#D62828'
  const secondaryColor = '#F4C430'
  const secondaryLightColor = '#7BD389'
  const accentColor = '#2A9D44'
  const pressKitPitch = `Resumen privado de QA para productores. ${runId}`

  await login(page)
  await expect(page.getByRole('heading', {name: 'Dashboard'})).toBeVisible()
  await expect(page.locator('.dashboard-desktop-toolbar')).toBeVisible()
  await expect(page.locator('.dashboard-sidebar')).toHaveCount(0)

  const bandCard = getDesktopBandSurface(page, fixture.band.name)
  await expect(bandCard).toBeVisible()
  await openBandWorkspace(page, bandCard, fixture.band.id)

  // General: identidad visual, orden de la pagina publica y SEO.
  await openSiteSection(page, fixture.band.id, 'general')
  await page.locator('input[name="colors.primary"]').fill(primaryColor)
  await page.locator('input[name="colors.secondary"]').fill(secondaryColor)
  await page.locator('input[name="colors.secondaryLight"]').fill(secondaryLightColor)
  await page.locator('input[name="colors.accent"]').fill(accentColor)
  const membersOrderItem = page.locator('.section-order-item').filter({hasText: 'Integrantes'}).first()
  const moveMembersUp = membersOrderItem.getByRole('button', {name: 'Subir'})
  if (await moveMembersUp.isEnabled()) {
    await moveMembersUp.click()
  }
  await page.locator('input[name="seo.title"]').fill(seoTitle)
  await page.locator('textarea[name="seo.description"]').fill(seoDescription)
  await page.locator('input[name="seo.keywords"]').fill(seoKeywords)
  // SEC-4: el kit interno ya no se edita desde el editor del sitio.
  await expect(page.locator('[name^="internalKit."]')).toHaveCount(0)
  await saveSiteEditor(page, fixture.band.id)

  // Bio: hero, historia y timeline. La vista previa se abre como overlay desde la savebar.
  await openSiteSection(page, fixture.band.id, 'bio')
  await expect(page.locator('.editor-preview-panel')).toHaveCount(0)
  await page.locator('input[name="hero.title"]').fill(heroTitle)
  await page.locator('.editor-savebar').getByRole('button', {name: 'Vista previa'}).click()
  await expect(page.locator('.editor-preview-overlay')).toBeVisible()
  await expect(page.locator('.editor-preview-overlay').getByRole('heading', {level: 1, name: heroTitle})).toBeVisible()
  await page.locator('.editor-preview-overlay').getByRole('button', {name: 'Cerrar', exact: true}).click()
  await expect(page.locator('.editor-preview-overlay')).toBeHidden()
  await page.locator('input[name="hero.showSpotlightCard"]').uncheck()
  await page.locator('textarea[name="about.content"]').fill(aboutContent)
  await page.locator('input[name="timelineSection.enabled"]').check()
  await page.locator('input[name="timelineSection.titulo"]').fill(timelineTitle)
  await page.locator('textarea[name="timelineSection.descripcion"]').fill(timelineDescription)
  await page.getByRole('button', {name: 'Agregar evento'}).click()
  await expect(page.getByText('Evento agregado.')).toBeVisible()
  const timelineEventNameInput = page.locator('input[name^="timelineSection.events."][name$=".name"]').last()
  const timelineSection = timelineEventNameInput.locator('xpath=ancestor::section[1]')
  await expect(timelineSection.getByText('Pendiente')).toBeVisible()
  await expect(timelineSection.locator('.editor-inline-note')).toContainText(
    'Completa los campos y guarda para habilitar la imagen.'
  )
  await timelineEventNameInput.fill(timelineEventName)
  await page.locator('input[name^="timelineSection.events."][name$=".date"]').last().fill('2024-02-20')
  await saveSiteEditor(page, fixture.band.id)

  // Shows.
  await openSiteSection(page, fixture.band.id, 'shows')
  await ensureArrayItem(page, 'Agregar show', 'input[name^="showsSection.shows."][name$=".venue"]')
  await page.locator('input[name="showsSection.titulo"]').fill('Shows QA')
  await page.locator('textarea[name="showsSection.descripcion"]').fill('Fechas de prueba para validar el bloque publico.')
  await page.locator('input[name^="showsSection.shows."][name$=".date"]').last().fill('2026-07-20')
  await page.locator('input[name^="showsSection.shows."][name$=".venue"]').last().fill(showVenue)
  await page.locator('input[name^="showsSection.shows."][name$=".location"]').last().fill(showLocation)
  await page
    .locator('input[name^="showsSection.shows."][name$=".ticketUrl"]')
    .last()
    .fill('https://example.com/e2e-show')
  await saveSiteEditor(page, fixture.band.id)

  // Imagenes: galeria.
  await openSiteSection(page, fixture.band.id, 'images')
  await ensureArrayItem(page, 'Agregar imagen', 'input[name^="gallerySection.items."][name$=".caption"]')
  await page.locator('input[name="gallerySection.titulo"]').fill('Galeria QA')
  await page.locator('input[name^="gallerySection.items."][name$=".alt"]').last().fill('Poster QA')
  await page.locator('input[name^="gallerySection.items."][name$=".caption"]').last().fill(galleryCaption)
  await page
    .locator('input[name^="gallerySection.items."][name$=".link"]')
    .last()
    .fill('https://example.com/e2e-gallery')
  await saveSiteEditor(page, fixture.band.id)

  // Redes: contacto, escuchanos y lanzamiento destacado (+ portada destacada).
  await openSiteSection(page, fixture.band.id, 'social')
  await page.locator('input[name="escuchanos.titulo"]').fill('Escuchanos')
  await page.locator('textarea[name="escuchanos.descripcion"]').fill(listenDescription)
  await page.locator('input[name="escuchanos.youtube.habilitado"]').check()
  await page.locator('input[name="escuchanos.youtube.titulo"]').fill('Canal principal')
  await ensureArrayItem(page, 'Agregar video', 'input[name^="escuchanos.youtube.videos."][name$=".titulo"]')
  await page.locator('input[name^="escuchanos.youtube.videos."][name$=".titulo"]').last().fill(youtubeVideoTitle)
  await page
    .locator('input[name^="escuchanos.youtube.videos."][name$=".url"]')
    .last()
    .fill('https://www.youtube.com/watch?v=dQw4w9WgXcQ')
  await page
    .locator('textarea[name^="escuchanos.youtube.videos."][name$=".descripcion"]')
    .last()
    .fill('Video destacado desde la prueba E2E.')

  await page.locator('input[name="escuchanos.spotify.habilitado"]').check()
  await page.locator('input[name="escuchanos.spotify.titulo"]').fill('Perfil oficial')
  await page.locator('input[name="escuchanos.spotify.perfil_url"]').fill(spotifyProfileUrl)
  await ensureArrayItem(page, 'Agregar playlist', 'input[name^="escuchanos.spotify.playlists."][name$=".titulo"]')
  await fillAllMatching(
    page,
    'input[name^="escuchanos.spotify.playlists."][name$=".titulo"]',
    (index) => `${spotifyPlaylistTitle} ${index + 1}`
  )
  await fillAllMatching(
    page,
    'input[name^="escuchanos.spotify.playlists."][name$=".url"]',
    (index) => `https://open.spotify.com/playlist/codexe2e${runId}${index + 1}`
  )
  await page.locator('input[name="contact.email"]').fill(contactEmail)
  await page.locator('input[name="contact.location"]').fill(contactLocation)
  await page.locator('input[name="contact.twitter"]').fill(contactTwitter)

  await page.locator('input[name="featuredRelease.eyebrow"]').fill(featuredEyebrow)
  await page.locator('input[name="featuredRelease.title"]').fill(featuredTitle)
  await page.locator('textarea[name="featuredRelease.description"]').fill(featuredDescription)
  await page.locator('input[name="featuredRelease.spotifyUrl"]').fill(featuredSpotifyUrl)
  await saveSiteEditor(page, fixture.band.id)

  const featuredUploader = page.locator('.asset-uploader').filter({hasText: 'Portada destacada'}).first()
  await featuredUploader.locator('input[type="file"]').setInputFiles(createUploadFile('featured-red.png', 'red'))
  await expect(featuredUploader.getByText('Imagen subida correctamente.')).toBeVisible()

  // Integrantes: alta pendiente, savebar fija, guardado y foto habilitada tras guardar.
  await openSiteSection(page, fixture.band.id, 'members')
  await page.getByRole('button', {name: 'Agregar integrante'}).click()
  await expect(page.getByText('Integrante agregado.')).toBeVisible()
  const memberNameInput = page.locator('input[name^="about.integrantes."][name$=".nombre"]').last()
  const memberSection = memberNameInput.locator('xpath=ancestor::section[1]')
  await expect(memberSection.getByText('Pendiente')).toBeVisible()
  await expect(memberSection.locator('.editor-inline-note')).toContainText(
    'Completa los campos y guarda para habilitar la imagen.'
  )
  await expect(memberSection.locator('input[type="file"]')).toBeDisabled()
  await memberSection.scrollIntoViewIfNeeded()
  const saveBarBox = await page.locator('.editor-savebar').boundingBox()
  expect(saveBarBox?.y ?? 999).toBeGreaterThanOrEqual(0)
  expect(saveBarBox?.y ?? 999).toBeLessThan(200)
  await memberNameInput.fill(memberName)
  await page
    .locator('input[name^="about.integrantes."][name$=".instrumento"]')
    .last()
    .fill(memberInstrument)
  await saveSiteEditor(page, fixture.band.id)
  await expect(memberSection.locator('input[type="file"]')).toBeEnabled()
  await memberSection.locator('input[type="file"]').setInputFiles(createUploadFile('member-red.png', 'red'))
  await expect(memberSection.getByText('Imagen subida correctamente.')).toBeVisible()

  // Persistencia: volver a entrar desde el dashboard.
  await page.goto('/dashboard')
  await expect(page.getByRole('heading', {name: 'Dashboard'})).toBeVisible()
  await openBandWorkspace(page, getDesktopBandSurface(page, fixture.band.name), fixture.band.id)

  await openSiteSection(page, fixture.band.id, 'general')
  await expect(page.locator('input[name="colors.primary"]')).toHaveValue(primaryColor)
  await expect(page.locator('input[name="colors.secondary"]')).toHaveValue(secondaryColor)
  await expect(page.locator('input[name="seo.title"]')).toHaveValue(seoTitle)
  await expect(page.locator('input[name="seo.keywords"]')).toHaveValue(seoKeywords)
  await expect(page.getByText('Guardado').first()).toBeVisible()

  await openSiteSection(page, fixture.band.id, 'bio')
  await expect(page.locator('input[name="hero.showSpotlightCard"]')).not.toBeChecked()

  await openSiteSection(page, fixture.band.id, 'social')
  await expect(page.locator('input[name="contact.email"]')).toHaveValue(contactEmail)
  await expect(page.locator('input[name="contact.twitter"]')).toHaveValue(contactTwitter)
  await expect(page.locator('input[name="featuredRelease.title"]')).toHaveValue(featuredTitle)
  const featuredPreview = await page
    .locator('.asset-uploader')
    .filter({hasText: 'Portada destacada'})
    .first()
    .locator('.asset-uploader__preview')
    .evaluate((node) => getComputedStyle(node).backgroundImage)
  expect(featuredPreview).not.toBe('none')

  // SEC-4: el kit interno se edita en el Centro de prensa y se guarda en Supabase (PATCH .../press-kit).
  await getWorkspaceNav(page).getByRole('link', {name: 'Centro de prensa', exact: true}).click()
  await expect(page).toHaveURL(new RegExp(`/dashboard/bands/${fixture.band.id}/press-kit$`))
  const pressKitForm = page.locator('form.press-kit-workspace')
  const pressKitSaveButton = pressKitForm.getByRole('button', {name: 'Guardar centro de prensa'})
  await expect(pressKitSaveButton).toBeDisabled()
  await pressKitForm.getByLabel('Pitch interno').fill(pressKitPitch)
  await expect(pressKitSaveButton).toBeEnabled()
  const pressKitResponsePromise = page.waitForResponse(
    (response) =>
      response.url().endsWith(`/api/dashboard/bands/${fixture.band.id}/press-kit`) &&
      response.request().method() === 'PATCH'
  )
  await pressKitSaveButton.click()
  const pressKitResponse = await pressKitResponsePromise
  const pressKitBody = await pressKitResponse.json().catch(() => ({}))
  expect(pressKitResponse.status(), JSON.stringify(pressKitBody)).toBe(200)
  expect(pressKitBody).toMatchObject({ok: true, pressKit: {bandId: fixture.band.id}})
  expect(typeof pressKitBody.pressKit?.savedAt).toBe('string')
  await expect(pressKitForm.getByText('Centro de prensa guardado.')).toBeVisible()
  await page.reload()
  await expect(page.locator('form.press-kit-workspace').getByLabel('Pitch interno')).toHaveValue(pressKitPitch)

  await page.goto(`/bandas/${fixture.band.slug}`)
  await expect(page.getByRole('heading', {level: 1, name: heroTitle})).toBeVisible()
  await expect(page.getByText(aboutContent)).toBeVisible()
  await expect(page.getByText(memberName)).toBeVisible()
  await expect(page.getByRole('heading', {level: 2, name: timelineTitle})).toBeVisible()
  await expect(page.getByText(timelineDescription)).toBeVisible()
  await expect(page.getByText(timelineEventName)).toBeVisible()
  await expect(page.getByRole('heading', {level: 2, name: featuredTitle})).toBeVisible()
  await expect(page.getByText(showVenue)).toBeVisible()
  await expect(page.locator(`img[alt="Foto de ${memberName}"]`)).toBeVisible()
  await expect(page.locator('.spotlight-card')).toHaveCount(0)
  await expect(page.locator('.public-hero__content')).toHaveClass(/public-hero__content--single/)
  await expect(page.getByText(youtubeVideoTitle)).toBeVisible()
  await expect(page.getByText(`${spotifyPlaylistTitle} 1`)).toBeVisible()
  await expect(page.locator(`iframe[title="YouTube: ${youtubeVideoTitle}"]`)).toBeVisible()
  await expect(page.locator('iframe[title="Spotify: perfil oficial"]')).toBeVisible()
  await expect(page.locator(`iframe[title="Spotify: ${spotifyPlaylistTitle} 1"]`)).toBeVisible()
  await expect(page.locator('.contact-panel--social[data-network="twitter"] .contact-panel__icon')).toBeVisible()
  await expect(page.getByRole('link', {name: 'X / Twitter'})).toHaveAttribute('href', contactTwitter)
  await expect(page.getByText(pressKitPitch)).toHaveCount(0)

  const membersHeadingBox = await page.getByRole('heading', {level: 2, name: 'La formacion actual'}).boundingBox()
  const historyHeadingBox = await page.locator('#historia .section-heading').boundingBox()
  expect(membersHeadingBox && historyHeadingBox ? membersHeadingBox.y < historyHeadingBox.y : false).toBe(true)

  const bandTheme = await page.locator('main.public-band-shell').evaluate((node) => ({
    primary: getComputedStyle(node).getPropertyValue('--band-primary').trim().toLowerCase(),
    secondary: getComputedStyle(node).getPropertyValue('--band-secondary').trim().toLowerCase(),
    accent: getComputedStyle(node).getPropertyValue('--band-accent').trim().toLowerCase(),
    secondaryLight: getComputedStyle(node).getPropertyValue('--band-secondary-light').trim().toLowerCase(),
  }))

  expect(bandTheme.primary).toBe(primaryColor.toLowerCase())
  expect(bandTheme.secondary).toBe(secondaryColor.toLowerCase())
  expect(bandTheme.accent).toBe(accentColor.toLowerCase())
  expect(bandTheme.secondaryLight).toBe(secondaryLightColor.toLowerCase())
})

test.describe('mobile dashboard', () => {
  test.use({viewport: {width: 390, height: 844}})

  test('owner can navigate the mobile dashboard and open fullscreen preview', async ({page}) => {
    test.skip(!fixture, fixtureState.ready ? undefined : fixtureState.reason)

    if (!fixture) {
      return
    }

    await page.goto('/login')
    await expect(page.locator('link[rel="manifest"]')).toHaveAttribute('href', '/manifest.webmanifest')
    await loginAs(page, fixture.email, fixture.password)
    await page.waitForFunction(async () => (await navigator.serviceWorker.getRegistrations()).length > 0)

    const serviceWorkers = await page.evaluate(async () => {
      const registrations = await navigator.serviceWorker.getRegistrations()
      return registrations.map((registration) => registration.scope)
    })

    expect(serviceWorkers.some((scope) => scope.includes('localhost'))).toBe(true)
    await expect(page.locator('.dashboard-mobile-appbar')).toBeVisible()
    await expect(page.locator('.dashboard-mobile-nav')).toBeVisible()
    await expect(page.locator('.dashboard-mobile-cta')).toBeVisible()
    await page.getByRole('link', {name: 'Cuenta', exact: true}).click()
    await expect(page).toHaveURL(/\/dashboard\/account$/)
    await expect(page.locator('.dashboard-account-card').first()).toContainText(fixture.email)
    await page.getByRole('link', {name: 'Bandas', exact: true}).click()
    await expect(page).toHaveURL(/\/dashboard$/)
    await page.getByRole('link', {name: 'Ir a cuenta'}).click()
    await expect(page).toHaveURL(/\/dashboard\/account$/)
    await page.getByRole('link', {name: 'Bandas', exact: true}).click()
    await expect(page).toHaveURL(/\/dashboard$/)

    const bandCard = page.locator('.dashboard-mobile-band-card').filter({hasText: fixture.band.name}).first()
    await openBandWorkspace(page, bandCard, fixture.band.id)

    await getWorkspaceNav(page).getByRole('link', {name: 'Sitio publico', exact: true}).click()
    await expect(page).toHaveURL(new RegExp(`/dashboard/bands/${fixture.band.id}/site$`))
    await expect(page.getByRole('heading', {name: 'Elige que parte de la web publica quieres editar.'})).toBeVisible()
    await page.locator(`a.band-workspace-card[href="/dashboard/bands/${fixture.band.id}/social"]`).click()
    await expect(page).toHaveURL(new RegExp(`/dashboard/bands/${fixture.band.id}/social$`))
    await expect(page.locator('input[name="contact.email"]')).toBeVisible()
    await expect(page.locator('.editor-preview-panel')).toBeHidden()
    // En mobile la navegacion entre secciones del editor son las pills de .editor-mobile-route-pills.
    await page.locator(`.editor-mobile-route-pills a[href="/dashboard/bands/${fixture.band.id}/preview"]`).click()
    await expect(page).toHaveURL(new RegExp(`/dashboard/bands/${fixture.band.id}/preview$`))
    await expect(page.locator('.editor-preview-panel')).toBeVisible()

    await page.getByRole('button', {name: 'Pantalla completa'}).click()
    await expect(page.locator('.editor-preview-overlay')).toBeVisible()
    await page.locator('.editor-preview-overlay').getByRole('button', {name: 'Cerrar', exact: true}).click()
    await expect(page.locator('.editor-preview-overlay')).toBeHidden()
  })
})

test('invitee can open the invite link, authenticate, and accept the band access', async ({page}) => {
  test.skip(!fixture, fixtureState.ready ? undefined : fixtureState.reason)
  test.skip(!fixture?.invitee, 'Missing invitee fixture. Configure E2E_INVITEE_* or use managed fixture.')

  if (!fixture || !fixture.invitee) {
    return
  }

  await login(page)
  const bandCard = getDesktopBandSurface(page, fixture.band.name)
  await expect(bandCard).toBeVisible()
  await bandCard.getByRole('link', {name: 'Equipo'}).click()
  await expect(page).toHaveURL(new RegExp(`/dashboard/bands/${fixture.band.id}/team$`))

  await page.locator('input[name="email"]').last().fill(fixture.invitee.email)
  await page.locator('form:has(input[name="email"]) select[name="role"]').selectOption('editor')
  await page.getByRole('button', {name: 'Enviar invitacion'}).click()

  await expect(
    page.getByText(
      /Invitacion enviada correctamente.|La invitacion fue creada, pero no se pudo enviar el email.|La invitacion pendiente fue actualizada.|La invitacion fue actualizada, pero no se pudo enviar el email.|Ese usuario ya pertenece a la banda./
    )
  ).toBeVisible()

  if (await page.getByText('Ese usuario ya pertenece a la banda.').isVisible()) {
    return
  }

  const inviteCard = page.locator('.member-card').filter({hasText: fixture.invitee.email}).first()
  await expect(inviteCard).toBeVisible()
  const inviteLink = inviteCard.getByRole('link', {name: 'Abrir enlace'})
  const inviteHref = await inviteLink.getAttribute('href')

  expect(inviteHref).toMatch(/^\/invite\//)

  await page.getByRole('button', {name: 'Cerrar sesion'}).click()
  await expect(page).toHaveURL(/\/login$/)

  await page.goto(inviteHref!)
  await expect(page.getByText('Inicia sesion con el email invitado para aceptar esta invitacion.')).toBeVisible()
  await page.getByRole('link', {name: 'Entrar para continuar'}).click()
  await expect(page).toHaveURL(/\/login\?next=/)

  const inviteLoginSurface = getVisibleLoginSurface(page)
  await inviteLoginSurface.getByLabel('Email').fill(fixture.invitee.email)
  await inviteLoginSurface.getByLabel('Password').fill(fixture.invitee.password)
  await inviteLoginSurface.getByRole('button', {name: 'Entrar'}).click()
  await expect(page).toHaveURL(new RegExp(`${inviteHref!.replace('/', '\\/')}$`))
  await expect(page.getByText('Todo listo. Acepta la invitacion para sumar esta banda a tu dashboard.')).toBeVisible()

  await page.getByRole('button', {name: 'Aceptar invitacion'}).click()
  await expect(page).toHaveURL(/\/dashboard(\?|$)/)

  const inviteeBandCard = getDesktopBandSurface(page, fixture.band.name)
  await expect(inviteeBandCard).toBeVisible()
})

test.describe('team mobile route', () => {
  test.use({viewport: {width: 390, height: 844}})

  test('manager can create an admin invite and see manual link actions', async ({page}) => {
    test.skip(!fixture, fixtureState.ready ? undefined : fixtureState.reason)
    test.skip(!fixture?.invitee, 'Missing invitee fixture. Configure E2E_INVITEE_* or use managed fixture.')

    if (!fixture || !fixture.invitee) {
      return
    }

    await login(page)
    await page.goto(`/dashboard/bands/${fixture.band.id}/team`)
    await expect(page).toHaveURL(new RegExp(`/dashboard/bands/${fixture.band.id}/team$`))
    await expect(page.getByRole('heading', {name: 'Miembros e invitaciones'})).toBeVisible()

    await page.locator('input[name="email"]').last().fill(fixture.invitee.email)
    await page.locator('form:has(input[name="email"]) select[name="role"]').selectOption('admin')
    await page.getByRole('button', {name: 'Enviar invitacion'}).click()

    await expect(
      page.getByText(
        /Invitacion enviada correctamente.|La invitacion fue creada, pero no se pudo enviar el email.|Usa el enlace manual para compartirla.|La invitacion pendiente fue actualizada.|La invitacion fue actualizada, pero no se pudo enviar el email.|Ese usuario ya pertenece a la banda./
      )
    ).toBeVisible()

    if (await page.getByText('Ese usuario ya pertenece a la banda.').isVisible()) {
      return
    }

    const inviteCard = page.locator('.member-card').filter({hasText: fixture.invitee.email}).first()
    await expect(inviteCard).toBeVisible()
    await expect(inviteCard.getByRole('link', {name: 'Abrir enlace'})).toBeVisible()
    await expect(inviteCard.getByRole('button', {name: 'Copiar enlace'})).toBeVisible()
    await expect(inviteCard).toContainText('Invitado como Admin')
  })
})
