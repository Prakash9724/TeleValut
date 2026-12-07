package com.televault.android

import android.content.Intent
import android.os.Bundle
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.animation.EnterTransition
import androidx.compose.animation.ExitTransition
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Backup
import androidx.compose.material.icons.filled.Description
import androidx.compose.material.icons.filled.Folder
import androidx.compose.material.icons.filled.PhotoLibrary
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material3.Icon
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.NavigationBarItemDefaults
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.navigation.NavType
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.currentBackStackEntryAsState
import androidx.navigation.compose.rememberNavController
import androidx.navigation.navArgument
import com.televault.android.ui.navigation.DeepLinkTarget
import com.televault.android.ui.navigation.NavRoutes
import com.televault.android.ui.navigation.parseTeleVaultDeepLink
import com.televault.android.ui.screens.DriveScreen
import com.televault.android.ui.screens.DocumentsScreen
import com.televault.android.ui.screens.LoginScreen
import com.televault.android.ui.screens.PhotosScreen
import com.televault.android.ui.screens.SettingsDetailSection
import com.televault.android.ui.screens.SettingsDetailScreen
import com.televault.android.ui.screens.SettingsScreen
import com.televault.android.ui.screens.SyncRunDetailScreen
import com.televault.android.ui.screens.SyncScreen
import com.televault.android.ui.theme.TeleVaultTheme
import com.televault.android.ui.theme.TvInk
import com.televault.android.ui.theme.TvSheet
import com.televault.android.ui.theme.TvSlate
import com.televault.android.ui.theme.rememberReducedMotion
import com.televault.android.ui.viewmodel.MainViewModel
import kotlinx.coroutines.delay

private enum class MainTab(val route: String, val label: String, val icon: ImageVector) {
    DRIVE(NavRoutes.DRIVE_PATTERN, "Drive", Icons.Default.Folder),
    PHOTOS(NavRoutes.PHOTOS, "Photos", Icons.Default.PhotoLibrary),
    DOCUMENTS(NavRoutes.DOCUMENTS, "Docs", Icons.Default.Description),
    SYNC(NavRoutes.SYNC, "Sync", Icons.Default.Backup),
    SETTINGS(NavRoutes.SETTINGS, "Settings", Icons.Default.Settings)
}

class MainActivity : ComponentActivity() {

    private val pendingDeepLinkState = mutableStateOf<DeepLinkTarget?>(null)

    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)
        pendingDeepLinkState.value = parseTeleVaultDeepLink(intent?.data)

        setContent {
            TeleVaultTheme {
                val vm: MainViewModel = viewModel()
                val isLoggedIn by vm.isLoggedIn.collectAsState()
                val pendingDeepLink by pendingDeepLinkState

                if (!isLoggedIn) {
                    LoginScreen(vm)
                } else {
                    MainShell(
                        vm = vm,
                        pendingDeepLink = pendingDeepLink,
                        onDeepLinkConsumed = { pendingDeepLinkState.value = null }
                    )
                }
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        parseTeleVaultDeepLink(intent.data)?.let { target ->
            pendingDeepLinkState.value = target
        }
    }
}

@Composable
private fun MainShell(
    vm: MainViewModel,
    pendingDeepLink: DeepLinkTarget?,
    onDeepLinkConsumed: () -> Unit
) {
    val navController = rememberNavController()
    val backStackEntry by navController.currentBackStackEntryAsState()
    val currentRoute = backStackEntry?.destination?.route
    val currentFolderArg = backStackEntry?.arguments?.getString("folderId")
    val reducedMotion = rememberReducedMotion()
    val context = LocalContext.current
    val snackbarHostState = remember { SnackbarHostState() }

    val driveUiState by vm.driveState.collectAsState()
    val photosUiState by vm.photosState.collectAsState()
    val documentsUiState by vm.documentsState.collectAsState()

    var activeChildBlocksExit by remember { mutableStateOf(false) }
    var exitArmed by remember { mutableStateOf(false) }

    LaunchedEffect(exitArmed) {
        if (exitArmed) {
            delay(2000L)
            exitArmed = false
        }
    }

    // Consume deep links cleanly with a valid root Drive parent back stack
    LaunchedEffect(pendingDeepLink) {
        val target = pendingDeepLink ?: return@LaunchedEffect
        navController.navigate(NavRoutes.DRIVE_ROOT) {
            popUpTo(0) { inclusive = true }
            launchSingleTop = true
        }
        when (target) {
            is DeepLinkTarget.Drive -> {
                if (!target.folderId.isNullOrBlank()) {
                    navController.navigate(NavRoutes.driveFolder(target.folderId))
                }
            }
            DeepLinkTarget.Photos -> navController.navigate(NavRoutes.PHOTOS) { launchSingleTop = true }
            DeepLinkTarget.Documents -> navController.navigate(NavRoutes.DOCUMENTS) { launchSingleTop = true }
            DeepLinkTarget.Sync -> navController.navigate(NavRoutes.SYNC) { launchSingleTop = true }
            DeepLinkTarget.Settings -> navController.navigate(NavRoutes.SETTINGS) { launchSingleTop = true }
        }
        onDeepLinkConsumed()
    }

    val isOnSettingsSubscreen = currentRoute?.startsWith("settings/") == true
    val isOnSyncSubscreen = currentRoute?.startsWith("sync/") == true
    val isDriveRoute = currentRoute == null || currentRoute.startsWith("drive")
    val isAtHomeRoot = isDriveRoute &&
        currentFolderArg.isNullOrBlank() &&
        driveUiState.selectedIds.isEmpty() &&
        driveUiState.searchQuery.isBlank() &&
        !driveUiState.showFavoritesOnly &&
        !activeChildBlocksExit

    val isNonHomeRootTab = !isDriveRoute &&
        !isOnSettingsSubscreen &&
        !isOnSyncSubscreen &&
        photosUiState.selectedIds.isEmpty() &&
        photosUiState.mediaFilter == null &&
        documentsUiState.selectedIds.isEmpty() &&
        documentsUiState.searchQuery.isBlank() &&
        documentsUiState.subtypeFilter == "all" &&
        !documentsUiState.favouritesOnly &&
        !activeChildBlocksExit

    // Rule (f): On any root tab other than Drive (Home), back navigates to Drive tab
    BackHandler(enabled = isNonHomeRootTab) {
        navController.navigate(NavRoutes.DRIVE_ROOT) {
            popUpTo(NavRoutes.DRIVE_PATTERN) { saveState = true }
            launchSingleTop = true
            restoreState = true
        }
    }

    // Rule (g): On Home root tab, first back prompts "Press back again to exit" for 2s;
    // when exitArmed becomes true, this handler disables so the 2nd swipe gets OS predictive back-to-home
    BackHandler(enabled = isAtHomeRoot && !exitArmed) {
        exitArmed = true
        Toast.makeText(context, "Press back again to exit", Toast.LENGTH_SHORT).show()
    }

    val currentTopTab = when {
        currentRoute?.startsWith("photos") == true -> MainTab.PHOTOS
        currentRoute?.startsWith("documents") == true -> MainTab.DOCUMENTS
        currentRoute?.startsWith("sync") == true -> MainTab.SYNC
        currentRoute?.startsWith("settings") == true -> MainTab.SETTINGS
        else -> MainTab.DRIVE
    }

    Scaffold(
        contentWindowInsets = WindowInsets.safeDrawing,
        snackbarHost = { SnackbarHost(snackbarHostState) },
        bottomBar = {
            if (!isOnSettingsSubscreen && !isOnSyncSubscreen) {
                NavigationBar(containerColor = TvSheet) {
                    MainTab.entries.forEach { tab ->
                        val selected = currentTopTab == tab
                        NavigationBarItem(
                            selected = selected,
                            onClick = {
                                if (tab == MainTab.DRIVE && currentTopTab == MainTab.DRIVE && !currentFolderArg.isNullOrBlank()) {
                                    navController.popBackStack(NavRoutes.DRIVE_PATTERN, inclusive = false)
                                } else {
                                    val dest = if (tab == MainTab.DRIVE) NavRoutes.DRIVE_ROOT else tab.route
                                    navController.navigate(dest) {
                                        popUpTo(NavRoutes.DRIVE_PATTERN) { saveState = true }
                                        launchSingleTop = true
                                        restoreState = true
                                    }
                                }
                            },
                            icon = { Icon(tab.icon, contentDescription = tab.label) },
                            label = { Text(tab.label) },
                            colors = NavigationBarItemDefaults.colors(
                                selectedIconColor = TvInk,
                                selectedTextColor = TvInk,
                                unselectedIconColor = TvSlate,
                                unselectedTextColor = TvSlate
                            )
                        )
                    }
                }
            }
        }
    ) { padding ->
        Box(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
        ) {
            NavHost(
                navController = navController,
                startDestination = NavRoutes.DRIVE_PATTERN,
                enterTransition = {
                    if (reducedMotion) EnterTransition.None
                    else fadeIn(tween(180)) + slideInHorizontally(tween(220)) { it / 8 }
                },
                exitTransition = {
                    if (reducedMotion) ExitTransition.None
                    else fadeOut(tween(150))
                },
                popEnterTransition = {
                    if (reducedMotion) EnterTransition.None
                    else fadeIn(tween(180)) + slideInHorizontally(tween(220)) { -it / 10 }
                },
                popExitTransition = {
                    if (reducedMotion) ExitTransition.None
                    else fadeOut(tween(180)) + slideOutHorizontally(tween(220)) { it / 6 }
                }
            ) {
                composable(
                    route = NavRoutes.DRIVE_PATTERN,
                    arguments = listOf(
                        navArgument("folderId") {
                            type = NavType.StringType
                            nullable = true
                            defaultValue = null
                        }
                    )
                ) { entry ->
                    val folderId = entry.arguments?.getString("folderId")
                    DriveScreen(
                        viewModel = vm,
                        folderId = folderId,
                        onOpenFolder = { nextId ->
                            navController.navigate(NavRoutes.driveFolder(nextId))
                        },
                        onNavigateUp = {
                            navController.popBackStack()
                        },
                        onBreadcrumbClick = { targetId ->
                            if (targetId == null) {
                                navController.popBackStack(NavRoutes.DRIVE_PATTERN, inclusive = false)
                            } else if (targetId != folderId) {
                                navController.navigate(NavRoutes.driveFolder(targetId)) {
                                    launchSingleTop = true
                                }
                            }
                        },
                        onOverlayBlockingBackChanged = { activeChildBlocksExit = it }
                    )
                }

                composable(NavRoutes.PHOTOS) {
                    PhotosScreen(
                        viewModel = vm,
                        onOverlayBlockingBackChanged = { activeChildBlocksExit = it }
                    )
                }

                composable(NavRoutes.DOCUMENTS) {
                    DocumentsScreen(
                        viewModel = vm,
                        onOpenFolderInDrive = { targetFolderId ->
                            if (targetFolderId.isNullOrBlank()) {
                                navController.navigate(NavRoutes.DRIVE_ROOT) {
                                    popUpTo(NavRoutes.DRIVE_PATTERN) { saveState = true }
                                    launchSingleTop = true
                                }
                            } else {
                                navController.navigate(NavRoutes.driveFolder(targetFolderId))
                            }
                        },
                        onOverlayBlockingBackChanged = { activeChildBlocksExit = it }
                    )
                }

                composable(NavRoutes.SYNC) {
                    activeChildBlocksExit = false
                    SyncScreen(
                        viewModel = vm,
                        onOpenRunDetail = { runId ->
                            navController.navigate(NavRoutes.syncRunDetail(runId))
                        }
                    )
                }

                composable(
                    route = NavRoutes.SYNC_RUN_DETAIL,
                    arguments = listOf(navArgument("runId") { type = NavType.StringType })
                ) { entry ->
                    activeChildBlocksExit = false
                    val runId = entry.arguments?.getString("runId") ?: ""
                    SyncRunDetailScreen(
                        runId = runId,
                        viewModel = vm,
                        onBack = { navController.popBackStack() },
                        onShowInDrive = { folderId ->
                            navController.navigate(NavRoutes.driveFolder(folderId)) {
                                popUpTo(NavRoutes.DRIVE_PATTERN) { saveState = true }
                                launchSingleTop = true
                            }
                        }
                    )
                }

                composable(NavRoutes.SETTINGS) {
                    activeChildBlocksExit = false
                    SettingsScreen(
                        viewModel = vm,
                        onOpenStorageDetails = { navController.navigate(NavRoutes.SETTINGS_STORAGE) },
                        onOpenDevicesDetails = { navController.navigate(NavRoutes.SETTINGS_DEVICES) },
                        onOpenSessionsDetails = { navController.navigate(NavRoutes.SETTINGS_SESSIONS) },
                        onOpenDiagnosticsDetails = { navController.navigate(NavRoutes.SETTINGS_DIAGNOSTICS) }
                    )
                }

                composable(NavRoutes.SETTINGS_STORAGE) {
                    SettingsDetailScreen(
                        title = "Storage Breakdown",
                        section = SettingsDetailSection.STORAGE,
                        viewModel = vm,
                        onBack = { navController.popBackStack() }
                    )
                }

                composable(NavRoutes.SETTINGS_DEVICES) {
                    SettingsDetailScreen(
                        title = "Synced Mobile Devices",
                        section = SettingsDetailSection.DEVICES,
                        viewModel = vm,
                        onBack = { navController.popBackStack() }
                    )
                }

                composable(NavRoutes.SETTINGS_SESSIONS) {
                    SettingsDetailScreen(
                        title = "Active Sessions",
                        section = SettingsDetailSection.SESSIONS,
                        viewModel = vm,
                        onBack = { navController.popBackStack() }
                    )
                }

                composable(NavRoutes.SETTINGS_DIAGNOSTICS) {
                    SettingsDetailScreen(
                        title = "Diagnostics",
                        section = SettingsDetailSection.DIAGNOSTICS,
                        viewModel = vm,
                        onBack = { navController.popBackStack() }
                    )
                }
            }
        }
    }
}
