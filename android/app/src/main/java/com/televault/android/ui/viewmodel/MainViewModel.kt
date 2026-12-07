package com.televault.android.ui.viewmodel

import android.app.Application
import android.net.Uri
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.viewModelScope
import com.televault.android.TeleVaultApp
import com.televault.android.data.local.BackupStatsSummary
import com.televault.android.data.local.MediaBackupEntity
import com.televault.android.data.local.OfflineDocumentEntity
import com.televault.android.data.local.SyncItemEntity
import com.televault.android.data.local.SyncRunEntity
import com.televault.android.data.remote.model.*
import com.televault.android.sync.BackupNotificationFormatter
import com.televault.android.sync.DeviceAlbum
import com.televault.android.sync.MediaStoreScanner
import com.televault.android.sync.SyncScheduler
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.FlowPreview
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.*
import kotlinx.coroutines.launch

enum class AuthStep {
    PHONE, OTP, TELEGRAM_2FA, TOTP
}

data class LoginUiState(
    val step: AuthStep = AuthStep.PHONE,
    val baseUrl: String = "",
    val phone: String = "",
    val code: String = "",
    val password2fa: String = "",
    val totpCode: String = "",
    val preAuthToken: String? = null,
    val cameFromTelegram2fa: Boolean = false,
    val isLoading: Boolean = false,
    val error: String? = null,
    val infoMessage: String? = null
)

data class FolderListingState(
    val folderId: String? = null,
    val breadcrumbs: List<BreadcrumbDto> = listOf(BreadcrumbDto(null, "My Drive")),
    val folders: List<FolderDto> = emptyList(),
    val files: List<FileDto> = emptyList(),
    val isLoading: Boolean = false,
    val error: String? = null
)

data class DriveUiState(
    val searchQuery: String = "",
    val showFavoritesOnly: Boolean = false,
    val categoryFilter: String? = null,
    val categoryCounts: CategoryCountsResponse? = null,
    val searchFolders: List<FolderDto> = emptyList(),
    val searchFiles: List<FileDto> = emptyList(),
    val isSearchLoading: Boolean = false,
    val searchError: String? = null,
    val selectedIds: Set<String> = emptySet(),
    val uploadProgress: Float? = null,
    val statusMessage: String? = null
)

data class PhotosUiState(
    val photos: List<FileDto> = emptyList(),
    val mediaFilter: String? = null,
    val categoryCounts: CategoryCountsResponse? = null,
    val selectedIds: Set<String> = emptySet(),
    val isLoading: Boolean = false,
    val error: String? = null,
    val nextCursor: String? = null,
    val hasMore: Boolean = false
)

data class DocumentsUiState(
    val documents: List<FileDto> = emptyList(),
    val subtypeFilter: String = "all",
    val searchQuery: String = "",
    val sort: String = "modified",
    val order: String = "desc",
    val groupBy: String = "none",
    val viewMode: String = "list",
    val dateFrom: String = "",
    val dateTo: String = "",
    val minSize: Long? = null,
    val maxSize: Long? = null,
    val folderId: String? = null,
    val favouritesOnly: Boolean = false,
    val subtypeCounts: Map<String, Int> = emptyMap(),
    val availableFolders: List<FolderDto> = emptyList(),
    val selectedIds: Set<String> = emptySet(),
    val nextCursor: String? = null,
    val hasMore: Boolean = false,
    val isLoading: Boolean = false,
    val isRefreshing: Boolean = false,
    val isOfflineMode: Boolean = false,
    val error: String? = null,
    val statusMessage: String? = null,
    val lastDeletedIds: List<String> = emptyList()
)

data class SettingsUiState(
    val user: UserDto? = null,
    val storageStats: StorageStatsDto? = null,
    val sessions: List<ActiveSessionDto> = emptyList(),
    val devices: List<DeviceDto> = emptyList(),
    val isLoading: Boolean = false,
    val error: String? = null,
    val message: String? = null
)

data class SyncCenterUiState(
    val summary: SyncSummaryDto? = null,
    val serverActiveItems: List<SyncItemDto> = emptyList(),
    val serverAttentionItems: List<SyncItemDto> = emptyList(),
    val attentionGroups: Map<String, Int> = emptyMap(),
    val attentionTotal: Int = 0,
    val selectedErrorGroup: String? = null,
    val historyRuns: List<SyncRunDto> = emptyList(),
    val historyTypeFilter: String? = null,
    val historyNextCursor: String? = null,
    val historyHasMore: Boolean = false,
    val pendingByBucket: Map<String, Int> = emptyMap(),
    val lastLocalBackupMs: Long = 0L,
    val isLoading: Boolean = false,
    val isOffline: Boolean = false,
    val error: String? = null,
    val statusMessage: String? = null
)

data class SyncRunDetailUiState(
    val runId: String = "",
    val detail: SyncRunDetailDto? = null,
    val items: List<SyncItemDto> = emptyList(),
    val query: String = "",
    val kindFilter: String = "all",
    val statusFilter: String = "all",
    val sort: String = "processed_at",
    val order: String = "desc",
    val nextCursor: String? = null,
    val hasMore: Boolean = false,
    val isLoading: Boolean = false,
    val isOfflineFallback: Boolean = false,
    val error: String? = null
)

class MainViewModel(
    application: Application,
    private val savedStateHandle: SavedStateHandle
) : AndroidViewModel(application) {

    private val app = application as TeleVaultApp
    val prefs = app.prefs
    val repo = app.repository
    private val dao = app.database.mediaBackupDao()
    private val offlineDao = app.database.offlineDocumentDao()

    val isLoggedIn: StateFlow<Boolean> = prefs.authState

    private val _loginState = MutableStateFlow(
        LoginUiState(
            step = savedStateHandle.get<String>(KEY_LOGIN_STEP)
                ?.let { runCatching { AuthStep.valueOf(it) }.getOrNull() } ?: AuthStep.PHONE,
            baseUrl = savedStateHandle.get<String>(KEY_LOGIN_BASE_URL) ?: prefs.getBaseUrl(),
            phone = savedStateHandle.get<String>(KEY_LOGIN_PHONE) ?: "",
            cameFromTelegram2fa = savedStateHandle.get<Boolean>(KEY_LOGIN_FROM_2FA) ?: false
        )
    )
    val loginState: StateFlow<LoginUiState> = _loginState.asStateFlow()

    private val _folderListings = MutableStateFlow<Map<String, FolderListingState>>(emptyMap())
    val folderListings: StateFlow<Map<String, FolderListingState>> = _folderListings.asStateFlow()

    private val _driveState = MutableStateFlow(
        DriveUiState(
            searchQuery = savedStateHandle.get<String>(KEY_DRIVE_SEARCH) ?: "",
            showFavoritesOnly = savedStateHandle.get<Boolean>(KEY_DRIVE_FAV_ONLY) ?: false,
            categoryFilter = savedStateHandle.get<String>(KEY_DRIVE_CATEGORY)
        )
    )
    val driveState: StateFlow<DriveUiState> = _driveState.asStateFlow()

    private val _photosState = MutableStateFlow(
        PhotosUiState(
            mediaFilter = savedStateHandle.get<String>(KEY_PHOTOS_FILTER)
        )
    )
    val photosState: StateFlow<PhotosUiState> = _photosState.asStateFlow()

    private var loadPhotosJob: Job? = null
    private var loadDocumentsJob: Job? = null
    private var searchDriveJob: Job? = null
    private var categoryCountsJob: Job? = null

    private val _documentsState = MutableStateFlow(
        DocumentsUiState(
            subtypeFilter = savedStateHandle.get<String>(KEY_DOCS_SUBTYPE) ?: "all",
            sort = savedStateHandle.get<String>(KEY_DOCS_SORT) ?: "modified",
            order = savedStateHandle.get<String>(KEY_DOCS_ORDER) ?: "desc",
            groupBy = savedStateHandle.get<String>(KEY_DOCS_GROUP) ?: "none",
            viewMode = savedStateHandle.get<String>(KEY_DOCS_VIEW) ?: "list"
        )
    )
    val documentsState: StateFlow<DocumentsUiState> = _documentsState.asStateFlow()

    val offlineDocuments: StateFlow<List<OfflineDocumentEntity>> = offlineDao.observeAll()
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), emptyList())

    val offlineDocumentIds: StateFlow<Set<String>> = offlineDocuments
        .map { list -> list.map { it.fileId }.toSet() }
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), emptySet())

    val offlineCacheUsageBytes: StateFlow<Long> = offlineDocuments
        .map { list -> list.sumOf { it.size } }
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), 0L)

    private val _offlineCacheLimitMb = MutableStateFlow(prefs.getOfflineCacheLimitMb())
    val offlineCacheLimitMb: StateFlow<Int> = _offlineCacheLimitMb.asStateFlow()

    private val _viewerMediaCacheBytes = MutableStateFlow(repo.getViewerAndMediaCacheBytes())
    val viewerMediaCacheBytes: StateFlow<Long> = _viewerMediaCacheBytes.asStateFlow()

    fun refreshViewerCacheSize() {
        viewModelScope.launch(Dispatchers.IO) {
            _viewerMediaCacheBytes.value = repo.getViewerAndMediaCacheBytes()
        }
    }

    fun saveImageToGallery(file: FileDto) {
        viewModelScope.launch {
            _driveState.update { it.copy(statusMessage = "Saving ${file.name} to gallery...") }
            repo.saveImageToDeviceGallery(file).onSuccess { path ->
                _driveState.update { it.copy(statusMessage = "Saved to $path") }
                refreshViewerCacheSize()
            }.onFailure { err ->
                _driveState.update { it.copy(statusMessage = err.message) }
            }
        }
    }

    private val _settingsState = MutableStateFlow(SettingsUiState(user = prefs.getUser()))
    val settingsState: StateFlow<SettingsUiState> = _settingsState.asStateFlow()

    @OptIn(FlowPreview::class)
    val backupStats: StateFlow<BackupStatsSummary> = dao.observeStats()
        .sample(250L)
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), BackupStatsSummary())

    // Strictly bounded to <= 20 active/queued items, throttled at 4 updates/sec (250ms)
    @OptIn(FlowPreview::class)
    val activeBackupQueue: StateFlow<List<MediaBackupEntity>> = dao.observeActiveQueue(20)
        .sample(250L)
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), emptyList())

    val failedBackupQueue: StateFlow<List<MediaBackupEntity>> = dao.observeFailedItems(50)
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), emptyList())

    val recentBackups: StateFlow<List<MediaBackupEntity>> = dao.observeRecent(80)
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), emptyList())

    private val _syncCenterState = MutableStateFlow(
        SyncCenterUiState(
            summary = repo.getCachedSyncSummary(),
            lastLocalBackupMs = prefs.getLastBackupAtMs()
        )
    )
    val syncCenterState: StateFlow<SyncCenterUiState> = _syncCenterState.asStateFlow()

    private val _runDetailState = MutableStateFlow(SyncRunDetailUiState())
    val runDetailState: StateFlow<SyncRunDetailUiState> = _runDetailState.asStateFlow()
    private var loadRunItemsJob: Job? = null

    private val _autoBackupEnabled = MutableStateFlow(prefs.isAutoBackupEnabled())
    val autoBackupEnabled: StateFlow<Boolean> = _autoBackupEnabled.asStateFlow()

    private val _wifiOnly = MutableStateFlow(prefs.isWifiOnly())
    val wifiOnly: StateFlow<Boolean> = _wifiOnly.asStateFlow()

    private val _chargingOnly = MutableStateFlow(prefs.isChargingOnly())
    val chargingOnly: StateFlow<Boolean> = _chargingOnly.asStateFlow()

    private val _batteryNotLow = MutableStateFlow(prefs.isBatteryNotLow())
    val batteryNotLow: StateFlow<Boolean> = _batteryNotLow.asStateFlow()

    private val _pauseOnRoaming = MutableStateFlow(prefs.isPauseOnRoaming())
    val pauseOnRoaming: StateFlow<Boolean> = _pauseOnRoaming.asStateFlow()

    private val _includePhotos = MutableStateFlow(prefs.isIncludePhotos())
    val includePhotos: StateFlow<Boolean> = _includePhotos.asStateFlow()

    private val _includeVideos = MutableStateFlow(prefs.isIncludeVideos())
    val includeVideos: StateFlow<Boolean> = _includeVideos.asStateFlow()

    private val _backupNewOnly = MutableStateFlow(prefs.isBackupNewOnly())
    val backupNewOnly: StateFlow<Boolean> = _backupNewOnly.asStateFlow()

    private val _maxFileSizeMb = MutableStateFlow(prefs.getMaxFileSizeMb())
    val maxFileSizeMb: StateFlow<Int> = _maxFileSizeMb.asStateFlow()

    private val _syncFrequency = MutableStateFlow(prefs.getSyncFrequency())
    val syncFrequency: StateFlow<String> = _syncFrequency.asStateFlow()

    private val _skipDuplicates = MutableStateFlow(prefs.isSkipDuplicates())
    val skipDuplicates: StateFlow<Boolean> = _skipDuplicates.asStateFlow()

    private val _selectedFolders = MutableStateFlow(prefs.getSelectedFolders())
    val selectedFolders: StateFlow<Set<String>> = _selectedFolders.asStateFlow()

    private val _backupFolderName = MutableStateFlow(prefs.getBackupFolderName())
    val backupFolderName: StateFlow<String> = _backupFolderName.asStateFlow()

    private val _deviceAlbums = MutableStateFlow<List<DeviceAlbum>>(emptyList())
    val deviceAlbums: StateFlow<List<DeviceAlbum>> = _deviceAlbums.asStateFlow()

    val isBackupRunning: StateFlow<Boolean> = SyncScheduler.observeIsManualOrActiveBackupRunning(app)
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), false)

    init {
        if (prefs.isLoggedIn()) {
            loadFolder(null)
            if (_driveState.value.searchQuery.isNotBlank()) {
                searchDrive(_driveState.value.searchQuery)
            } else if (_driveState.value.showFavoritesOnly) {
                loadFavoritesIntoDrive()
            }
            loadPhotos(reset = true, filter = _photosState.value.mediaFilter)
            loadDocuments(reset = true)
            loadSettingsData()
        }
    }

    // ---------------- Auth ----------------
    fun updateBaseUrl(url: String) {
        savedStateHandle[KEY_LOGIN_BASE_URL] = url
        _loginState.update { it.copy(baseUrl = url, error = null) }
    }

    fun updatePhone(phone: String) {
        savedStateHandle[KEY_LOGIN_PHONE] = phone
        _loginState.update { it.copy(phone = phone, error = null) }
    }

    fun updateOtpCode(code: String) {
        _loginState.update { it.copy(code = code, error = null) }
    }

    fun update2faPassword(pwd: String) {
        _loginState.update { it.copy(password2fa = pwd, error = null) }
    }

    fun updateTotpCode(code: String) {
        _loginState.update { it.copy(totpCode = code, error = null) }
    }

    fun sendOtp() {
        val state = _loginState.value
        prefs.setBaseUrl(state.baseUrl)
        viewModelScope.launch {
            _loginState.update { it.copy(isLoading = true, error = null) }
            repo.sendOtp(state.phone).onSuccess { res ->
                savedStateHandle[KEY_LOGIN_STEP] = AuthStep.OTP.name
                _loginState.update {
                    it.copy(step = AuthStep.OTP, isLoading = false, infoMessage = res.message)
                }
            }.onFailure { err ->
                _loginState.update { it.copy(isLoading = false, error = err.message) }
            }
        }
    }

    fun verifyOtp() {
        val state = _loginState.value
        prefs.setBaseUrl(state.baseUrl)
        viewModelScope.launch {
            _loginState.update { it.copy(isLoading = true, error = null) }
            repo.verifyOtp(state.phone, state.code).onSuccess { res ->
                handleAuthResult(res, from2fa = false)
            }.onFailure { err ->
                _loginState.update { it.copy(isLoading = false, error = err.message) }
            }
        }
    }

    fun verifyTelegram2fa() {
        val state = _loginState.value
        viewModelScope.launch {
            _loginState.update { it.copy(isLoading = true, error = null) }
            repo.verifyTelegram2fa(state.password2fa, state.phone).onSuccess { res ->
                handleAuthResult(res, from2fa = true)
            }.onFailure { err ->
                _loginState.update { it.copy(isLoading = false, error = err.message) }
            }
        }
    }

    fun verifyTotp() {
        val state = _loginState.value
        val preAuth = state.preAuthToken ?: return
        viewModelScope.launch {
            _loginState.update { it.copy(isLoading = true, error = null) }
            repo.verifyTotp(state.totpCode, preAuth).onSuccess { res ->
                handleAuthResult(res, from2fa = state.cameFromTelegram2fa)
            }.onFailure { err ->
                _loginState.update { it.copy(isLoading = false, error = err.message) }
            }
        }
    }

    private fun handleAuthResult(res: AuthResponse, from2fa: Boolean) {
        when {
            res.needs2fa -> {
                savedStateHandle[KEY_LOGIN_STEP] = AuthStep.TELEGRAM_2FA.name
                _loginState.update {
                    it.copy(step = AuthStep.TELEGRAM_2FA, isLoading = false, infoMessage = res.message)
                }
            }
            res.needsTotp -> {
                savedStateHandle[KEY_LOGIN_STEP] = AuthStep.TOTP.name
                savedStateHandle[KEY_LOGIN_FROM_2FA] = from2fa
                _loginState.update {
                    it.copy(
                        step = AuthStep.TOTP,
                        preAuthToken = res.preAuthToken,
                        cameFromTelegram2fa = from2fa,
                        isLoading = false,
                        infoMessage = res.message
                    )
                }
            }
            !res.accessToken.isNullOrBlank() -> {
                savedStateHandle[KEY_LOGIN_STEP] = AuthStep.PHONE.name
                savedStateHandle[KEY_LOGIN_FROM_2FA] = false
                _loginState.update { LoginUiState(baseUrl = prefs.getBaseUrl()) }
                if (prefs.isAutoBackupEnabled()) {
                    SyncScheduler.scheduleFromPrefs(app, prefs)
                }
                loadFolder(null)
                loadPhotos(reset = true)
                loadDocuments(reset = true)
                loadSettingsData()
            }
            else -> _loginState.update { it.copy(isLoading = false, error = res.message) }
        }
    }

    fun stepBackLogin() {
        val current = _loginState.value
        val prevStep = when (current.step) {
            AuthStep.PHONE -> AuthStep.PHONE
            AuthStep.OTP -> AuthStep.PHONE
            AuthStep.TELEGRAM_2FA -> AuthStep.OTP
            AuthStep.TOTP -> if (current.cameFromTelegram2fa) AuthStep.TELEGRAM_2FA else AuthStep.OTP
        }
        savedStateHandle[KEY_LOGIN_STEP] = prevStep.name
        _loginState.update {
            it.copy(step = prevStep, error = null, infoMessage = null)
        }
    }

    // ---------------- Drive ----------------
    private fun keyFor(folderId: String?, category: String? = _driveState.value.categoryFilter): String {
        val base = folderId?.takeIf { it.isNotBlank() } ?: "root"
        val cat = category?.takeIf { it.isNotBlank() && it != "all" } ?: "all"
        return "$base::$cat"
    }

    fun loadCategoryCounts(folderId: String? = null) {
        categoryCountsJob?.cancel()
        categoryCountsJob = viewModelScope.launch {
            repo.getCategoryCounts(folderId).onSuccess { counts ->
                _driveState.update { it.copy(categoryCounts = counts) }
                if (folderId.isNullOrBlank() || folderId == "root") {
                    _photosState.update { it.copy(categoryCounts = counts) }
                }
            }
        }
    }

    fun loadFolder(folderId: String?, forceRefresh: Boolean = false) {
        val category = _driveState.value.categoryFilter
        val key = keyFor(folderId, category)
        val existing = _folderListings.value[key]
        if (!forceRefresh && existing != null && existing.error == null && !existing.isLoading &&
            (existing.folders.isNotEmpty() || existing.files.isNotEmpty())
        ) {
            return
        }
        viewModelScope.launch {
            _folderListings.update { map ->
                val cur = map[key] ?: FolderListingState(folderId = folderId)
                map + (key to cur.copy(isLoading = true, error = null))
            }
            repo.getFolderContents(folderId, category = category).onSuccess { (detail, files) ->
                val breadcrumbs = detail?.breadcrumbs?.ifEmpty {
                    listOf(BreadcrumbDto(null, "My Drive"))
                } ?: listOf(BreadcrumbDto(null, "My Drive"))
                _folderListings.update { map ->
                    map + (
                        key to FolderListingState(
                            folderId = folderId,
                            breadcrumbs = breadcrumbs,
                            folders = detail?.subfolders ?: emptyList(),
                            files = files,
                            isLoading = false,
                            error = null
                        )
                    )
                }
            }.onFailure { err ->
                _folderListings.update { map ->
                    val cur = map[key] ?: FolderListingState(folderId = folderId)
                    map + (key to cur.copy(isLoading = false, error = err.message ?: "Failed to load folder"))
                }
            }
        }
        loadCategoryCounts(folderId)
    }

    fun setDriveCategoryFilter(category: String?, currentFolderId: String?) {
        val normalized = category?.takeIf { it.isNotBlank() && it != "all" }
        savedStateHandle[KEY_DRIVE_CATEGORY] = normalized
        _driveState.update { it.copy(categoryFilter = normalized) }
        if (_driveState.value.searchQuery.isNotBlank()) {
            searchDrive(_driveState.value.searchQuery)
        } else {
            loadFolder(currentFolderId, forceRefresh = true)
        }
    }

    fun searchDrive(query: String) {
        savedStateHandle[KEY_DRIVE_SEARCH] = query
        _driveState.update { it.copy(searchQuery = query, searchError = null) }
        if (query.isBlank()) {
            searchDriveJob?.cancel()
            _driveState.update { it.copy(searchFolders = emptyList(), searchFiles = emptyList(), isSearchLoading = false) }
            return
        }
        searchDriveJob?.cancel()
        searchDriveJob = viewModelScope.launch {
            _driveState.update { it.copy(isSearchLoading = true, searchError = null) }
            repo.search(query, category = _driveState.value.categoryFilter).onSuccess { res ->
                _driveState.update {
                    it.copy(
                        searchFolders = res.folders,
                        searchFiles = res.files,
                        isSearchLoading = false,
                        searchError = null
                    )
                }
            }.onFailure { err ->
                _driveState.update {
                    it.copy(isSearchLoading = false, searchError = err.message ?: "Search failed")
                }
            }
        }
    }

    fun toggleFavoritesFilter() {
        val next = !_driveState.value.showFavoritesOnly
        savedStateHandle[KEY_DRIVE_FAV_ONLY] = next
        _driveState.update { it.copy(showFavoritesOnly = next) }
        if (next) {
            loadFavoritesIntoDrive()
        }
    }

    fun clearSearchAndFilters() {
        savedStateHandle[KEY_DRIVE_SEARCH] = ""
        savedStateHandle[KEY_DRIVE_FAV_ONLY] = false
        savedStateHandle[KEY_DRIVE_CATEGORY] = null
        searchDriveJob?.cancel()
        _driveState.update {
            it.copy(
                searchQuery = "",
                showFavoritesOnly = false,
                categoryFilter = null,
                searchFolders = emptyList(),
                searchFiles = emptyList(),
                searchError = null,
                isSearchLoading = false
            )
        }
    }

    private fun loadFavoritesIntoDrive() {
        viewModelScope.launch {
            _driveState.update { it.copy(isSearchLoading = true, searchError = null) }
            repo.getFavorites().onSuccess { res ->
                _driveState.update {
                    it.copy(searchFolders = res.folders, searchFiles = res.files, isSearchLoading = false)
                }
            }.onFailure { err ->
                _driveState.update { it.copy(isSearchLoading = false, searchError = err.message ?: "Failed to load favorites") }
            }
        }
    }

    fun toggleDriveSelection(id: String) {
        _driveState.update { s ->
            val next = s.selectedIds.toMutableSet()
            if (id in next) next.remove(id) else next.add(id)
            s.copy(selectedIds = next)
        }
    }

    fun clearDriveSelection() {
        _driveState.update { it.copy(selectedIds = emptySet()) }
    }

    fun createFolder(name: String, parentId: String?) {
        if (name.isBlank()) return
        viewModelScope.launch {
            repo.createFolder(name, parentId).onSuccess {
                loadFolder(parentId, forceRefresh = true)
            }.onFailure { err ->
                _driveState.update { it.copy(statusMessage = err.message) }
            }
        }
    }

    fun toggleFileFavorite(fileId: String) {
        viewModelScope.launch {
            repo.toggleFileFavorite(fileId).onSuccess { res ->
                _folderListings.update { map ->
                    map.mapValues { (_, listing) ->
                        listing.copy(
                            files = listing.files.map {
                                if (it.id == fileId) it.copy(isFavorite = res.isFavorite) else it
                            }
                        )
                    }
                }
                _driveState.update { s ->
                    s.copy(
                        searchFiles = s.searchFiles.map {
                            if (it.id == fileId) it.copy(isFavorite = res.isFavorite) else it
                        }
                    )
                }
                _photosState.update { s ->
                    s.copy(
                        photos = s.photos.map {
                            if (it.id == fileId) it.copy(isFavorite = res.isFavorite) else it
                        }
                    )
                }
            }
        }
    }

    fun toggleFolderFavorite(folderId: String) {
        viewModelScope.launch {
            repo.toggleFolderFavorite(folderId).onSuccess { res ->
                _folderListings.update { map ->
                    map.mapValues { (_, listing) ->
                        listing.copy(
                            folders = listing.folders.map {
                                if (it.id == folderId) it.copy(isFavorite = res.isFavorite) else it
                            }
                        )
                    }
                }
            }
        }
    }

    fun deleteFile(fileId: String) {
        viewModelScope.launch {
            repo.deleteFile(fileId).onSuccess {
                _folderListings.update { map ->
                    map.mapValues { (_, listing) ->
                        listing.copy(files = listing.files.filterNot { it.id == fileId })
                    }
                }
                _driveState.update { s ->
                    s.copy(
                        searchFiles = s.searchFiles.filterNot { it.id == fileId },
                        selectedIds = s.selectedIds - fileId,
                        statusMessage = "Moved to Trash"
                    )
                }
                _photosState.update { s ->
                    s.copy(
                        photos = s.photos.filterNot { it.id == fileId },
                        selectedIds = s.selectedIds - fileId
                    )
                }
            }.onFailure { err ->
                _driveState.update { it.copy(statusMessage = err.message) }
            }
        }
    }

    fun deleteFolder(folderId: String) {
        viewModelScope.launch {
            repo.deleteFolder(folderId).onSuccess {
                _folderListings.update { map ->
                    map.mapValues { (_, listing) ->
                        listing.copy(folders = listing.folders.filterNot { it.id == folderId })
                    }
                }
                _driveState.update { s ->
                    s.copy(selectedIds = s.selectedIds - folderId, statusMessage = "Folder moved to Trash")
                }
            }
        }
    }

    fun uploadSelectedDocument(uri: Uri, targetFolderId: String?) {
        viewModelScope.launch(Dispatchers.IO) {
            val meta = MediaStoreScanner.inspectOpenableUri(app, uri)
            if (meta == null) {
                _driveState.update { it.copy(statusMessage = "Unable to read file size") }
                return@launch
            }
            _driveState.update { it.copy(uploadProgress = 0.02f, statusMessage = "Preparing ${meta.fileName}...") }
            val sha = MediaStoreScanner.computeSha256(app.contentResolver, uri) ?: ""
            repo.uploadUriToVault(
                uri = uri,
                fileName = meta.fileName,
                mimeType = meta.mimeType,
                totalSize = meta.sizeBytes,
                sha256 = sha,
                folderId = targetFolderId
            ) { pct ->
                _driveState.update { it.copy(uploadProgress = pct) }
            }.onSuccess {
                _driveState.update { it.copy(uploadProgress = null, statusMessage = "Uploaded ${meta.fileName}") }
                loadFolder(targetFolderId, forceRefresh = true)
            }.onFailure { err ->
                _driveState.update { it.copy(uploadProgress = null, statusMessage = err.message) }
            }
        }
    }

    fun downloadFile(file: FileDto) {
        viewModelScope.launch {
            _driveState.update { it.copy(statusMessage = "Downloading ${file.name}...") }
            repo.downloadToPublicDownloads(file).onSuccess { path ->
                _driveState.update { it.copy(statusMessage = "Saved to $path") }
            }.onFailure { err ->
                _driveState.update { it.copy(statusMessage = err.message) }
            }
        }
    }

    fun shareFile(file: FileDto, onReady: (String) -> Unit) {
        viewModelScope.launch {
            repo.createShareLink(fileId = file.id, folderId = null).onSuccess { link ->
                val fullUrl = "${prefs.getBaseUrl()}/s/${link.token}"
                onReady(fullUrl)
            }.onFailure { err ->
                _driveState.update { it.copy(statusMessage = err.message) }
            }
        }
    }

    fun clearDriveStatus() {
        _driveState.update { it.copy(statusMessage = null) }
    }

    // ---------------- Photos ----------------
    fun loadPhotos(reset: Boolean = false, filter: String? = _photosState.value.mediaFilter) {
        val normalized = when (filter?.lowercase()) {
            "photo", "photos" -> "photo"
            "video", "videos" -> "video"
            "favorites" -> "favorites"
            else -> null
        }
        savedStateHandle[KEY_PHOTOS_FILTER] = normalized
        loadPhotosJob?.cancel()
        val filterChanged = normalized != _photosState.value.mediaFilter
        loadPhotosJob = viewModelScope.launch {
            val cursor = if (reset || filterChanged) null else _photosState.value.nextCursor
            _photosState.update { cur ->
                cur.copy(
                    photos = if (reset && filterChanged) emptyList() else cur.photos,
                    nextCursor = if (reset) null else cur.nextCursor,
                    hasMore = if (reset) false else cur.hasMore,
                    isLoading = true,
                    error = null,
                    mediaFilter = normalized
                )
            }
            if (reset) {
                loadCategoryCounts(null)
            }
            val apiCat = if (normalized == "favorites") null else normalized
            val favFlag = if (normalized == "favorites") true else null
            repo.getPhotos(cursor = cursor, category = apiCat, favorites = favFlag).onSuccess { res ->
                _photosState.update { state ->
                    val merged = if (reset || filterChanged) res.files else state.photos + res.files
                    state.copy(
                        photos = merged,
                        nextCursor = res.nextCursor,
                        hasMore = res.hasMore,
                        isLoading = false,
                        error = null
                    )
                }
            }.onFailure { err ->
                if (err is kotlinx.coroutines.CancellationException) throw err
                _photosState.update { it.copy(isLoading = false, error = err.message ?: "Failed to load photos") }
            }
        }
    }

    fun togglePhotoSelection(id: String) {
        _photosState.update { s ->
            val next = s.selectedIds.toMutableSet()
            if (id in next) next.remove(id) else next.add(id)
            s.copy(selectedIds = next)
        }
    }

    fun clearPhotoSelection() {
        _photosState.update { it.copy(selectedIds = emptySet()) }
    }

    fun prioritizeVideoThumbnail(fileId: String) {
        viewModelScope.launch {
            repo.prioritizeThumbnail(fileId)
        }
    }

    // ---------------- Documents (Non-Media) ----------------
    fun loadDocuments(reset: Boolean = true, pullToRefresh: Boolean = false) {
        loadDocumentsJob?.cancel()
        loadDocumentsJob = viewModelScope.launch {
            val st = _documentsState.value
            val cursor = if (reset) null else st.nextCursor
            _documentsState.update {
                it.copy(
                    documents = if (reset && !pullToRefresh) emptyList() else it.documents,
                    nextCursor = if (reset) null else it.nextCursor,
                    hasMore = if (reset) false else it.hasMore,
                    isLoading = !pullToRefresh && (reset || it.documents.isEmpty()),
                    isRefreshing = pullToRefresh,
                    error = null,
                    isOfflineMode = false
                )
            }
            if (reset && st.availableFolders.isEmpty()) {
                repo.getFolders(null).onSuccess { folders ->
                    _documentsState.update { it.copy(availableFolders = folders) }
                }
            }
            repo.getDocuments(
                subtype = st.subtypeFilter,
                query = st.searchQuery,
                sort = st.sort,
                order = st.order,
                minSize = st.minSize,
                maxSize = st.maxSize,
                dateFrom = st.dateFrom,
                dateTo = st.dateTo,
                folderId = st.folderId,
                favourites = st.favouritesOnly,
                cursor = cursor,
                limit = 60
            ).onSuccess { res ->
                _documentsState.update { cur ->
                    val merged = if (reset) res.files else cur.documents + res.files
                    cur.copy(
                        documents = merged,
                        subtypeCounts = res.subtypeCounts ?: cur.subtypeCounts,
                        nextCursor = res.nextCursor,
                        hasMore = res.hasMore,
                        isLoading = false,
                        isRefreshing = false,
                        isOfflineMode = false,
                        error = null
                    )
                }
            }.onFailure { err ->
                if (err is kotlinx.coroutines.CancellationException) throw err
                val offlineCached = if (reset) repo.getCachedOfflineDocuments() else emptyList()
                if (offlineCached.isNotEmpty()) {
                    val filteredOffline = filterOfflineDocsLocally(offlineCached, _documentsState.value)
                    _documentsState.update {
                        it.copy(
                            documents = filteredOffline,
                            isLoading = false,
                            isRefreshing = false,
                            isOfflineMode = true,
                            error = null,
                            statusMessage = "Offline — showing cached documents"
                        )
                    }
                } else {
                    _documentsState.update {
                        it.copy(
                            isLoading = false,
                            isRefreshing = false,
                            isOfflineMode = true,
                            error = err.message ?: "Failed to load documents"
                        )
                    }
                }
            }
        }
    }

    private fun filterOfflineDocsLocally(list: List<FileDto>, st: DocumentsUiState): List<FileDto> {
        val q = st.searchQuery.trim().lowercase()
        val sub = st.subtypeFilter.lowercase()
        return list.filter { f ->
            val matchesQ = q.isBlank() || f.name.lowercase().contains(q)
            val matchesSub = when (sub) {
                "all" -> true
                "text_code" -> f.category == "document" && (f.subtype == "text" || f.subtype == "code")
                "archive" -> f.category == "archive"
                "audio" -> f.category == "audio"
                "other" -> f.category == "other" || (f.category == "document" && f.subtype == "other")
                else -> f.category == "document" && f.subtype == sub
            }
            val matchesFav = !st.favouritesOnly || f.isFavorite
            matchesQ && matchesSub && matchesFav
        }
    }

    fun setDocumentsSubtype(subtype: String) {
        savedStateHandle[KEY_DOCS_SUBTYPE] = subtype
        _documentsState.update { it.copy(subtypeFilter = subtype, selectedIds = emptySet()) }
        loadDocuments(reset = true)
    }

    fun setDocumentsSearch(query: String) {
        _documentsState.update { it.copy(searchQuery = query) }
        loadDocuments(reset = true)
    }

    fun setDocumentsSort(sort: String, order: String) {
        savedStateHandle[KEY_DOCS_SORT] = sort
        savedStateHandle[KEY_DOCS_ORDER] = order
        _documentsState.update { it.copy(sort = sort, order = order) }
        loadDocuments(reset = true)
    }

    fun setDocumentsGroupBy(groupBy: String) {
        savedStateHandle[KEY_DOCS_GROUP] = groupBy
        _documentsState.update { it.copy(groupBy = groupBy) }
    }

    fun setDocumentsViewMode(viewMode: String) {
        savedStateHandle[KEY_DOCS_VIEW] = viewMode
        _documentsState.update { it.copy(viewMode = viewMode) }
    }

    fun setDocumentsFilters(
        dateFrom: String,
        dateTo: String,
        minSize: Long?,
        maxSize: Long?,
        folderId: String?,
        favouritesOnly: Boolean
    ) {
        _documentsState.update {
            it.copy(
                dateFrom = dateFrom,
                dateTo = dateTo,
                minSize = minSize,
                maxSize = maxSize,
                folderId = folderId,
                favouritesOnly = favouritesOnly
            )
        }
        loadDocuments(reset = true)
    }

    fun clearDocumentsSearchAndFilters() {
        savedStateHandle[KEY_DOCS_SUBTYPE] = "all"
        _documentsState.update {
            it.copy(
                subtypeFilter = "all",
                searchQuery = "",
                dateFrom = "",
                dateTo = "",
                minSize = null,
                maxSize = null,
                folderId = null,
                favouritesOnly = false
            )
        }
        loadDocuments(reset = true)
    }

    fun toggleDocumentSelection(id: String) {
        _documentsState.update { s ->
            val next = s.selectedIds.toMutableSet()
            if (id in next) next.remove(id) else next.add(id)
            s.copy(selectedIds = next)
        }
    }

    fun clearDocumentSelection() {
        _documentsState.update { it.copy(selectedIds = emptySet()) }
    }

    fun toggleDocumentFavorite(fileId: String) {
        viewModelScope.launch {
            repo.toggleFileFavorite(fileId).onSuccess { res ->
                _documentsState.update { st ->
                    st.copy(
                        documents = st.documents.map {
                            if (it.id == fileId) it.copy(isFavorite = res.isFavorite) else it
                        }
                    )
                }
            }.onFailure { err ->
                _documentsState.update { it.copy(statusMessage = err.message) }
            }
        }
    }

    fun toggleSaveDocumentOffline(file: FileDto) {
        viewModelScope.launch {
            if (file.id in offlineDocumentIds.value) {
                repo.removeOfflineDocument(file.id)
                _documentsState.update { it.copy(statusMessage = "Removed ${file.name} from offline cache") }
            } else {
                _documentsState.update { it.copy(statusMessage = "Saving ${file.name} for offline...") }
                repo.saveDocumentOffline(file).onSuccess {
                    _documentsState.update { it.copy(statusMessage = "Saved ${file.name} for offline") }
                }.onFailure { err ->
                    _documentsState.update { it.copy(statusMessage = err.message ?: "Offline save failed") }
                }
            }
        }
    }

    fun clearOfflineCache() {
        viewModelScope.launch {
            repo.clearAllOfflineDocuments()
            repo.clearViewerAndMediaCaches()
            _viewerMediaCacheBytes.value = 0L
            _documentsState.update { it.copy(statusMessage = "Cleared all offline & viewer cache files") }
        }
    }

    fun setOfflineCacheLimitMb(mb: Int) {
        prefs.setOfflineCacheLimitMb(mb)
        _offlineCacheLimitMb.value = prefs.getOfflineCacheLimitMb()
    }

    fun renameDocument(fileId: String, newName: String) {
        if (newName.isBlank()) return
        viewModelScope.launch {
            repo.renameFile(fileId, newName).onSuccess { updated ->
                _documentsState.update { st ->
                    st.copy(
                        documents = st.documents.map { if (it.id == fileId) updated else it },
                        statusMessage = "Renamed to ${updated.name}"
                    )
                }
            }.onFailure { err ->
                _documentsState.update { it.copy(statusMessage = err.message ?: "Rename failed") }
            }
        }
    }

    fun moveDocuments(fileIds: List<String>, targetFolderId: String?) {
        viewModelScope.launch {
            fileIds.forEach { fid ->
                repo.moveFile(fid, targetFolderId)
            }
            clearDocumentSelection()
            loadDocuments(reset = true)
            _documentsState.update { it.copy(statusMessage = "Moved ${fileIds.size} item(s)") }
        }
    }

    fun deleteDocumentsWithUndo(fileIds: List<String>) {
        if (fileIds.isEmpty()) return
        viewModelScope.launch {
            fileIds.forEach { fid -> repo.deleteFile(fid) }
            val idSet = fileIds.toSet()
            _documentsState.update { st ->
                st.copy(
                    documents = st.documents.filterNot { it.id in idSet },
                    selectedIds = st.selectedIds - idSet,
                    lastDeletedIds = fileIds,
                    statusMessage = "Moved ${fileIds.size} item(s) to Trash"
                )
            }
        }
    }

    fun undoLastDocumentDelete() {
        val ids = _documentsState.value.lastDeletedIds
        if (ids.isEmpty()) return
        viewModelScope.launch {
            ids.forEach { fid -> repo.restoreFile(fid) }
            _documentsState.update { it.copy(lastDeletedIds = emptyList(), statusMessage = "Restored") }
            loadDocuments(reset = true)
        }
    }

    fun openWithExternalApp(file: FileDto, onReady: (java.io.File) -> Unit) {
        viewModelScope.launch {
            _documentsState.update { it.copy(statusMessage = "Preparing ${file.name}...") }
            repo.prepareFileForExternalOpen(file).onSuccess { localFile ->
                _documentsState.update { it.copy(statusMessage = null) }
                onReady(localFile)
            }.onFailure { err ->
                _documentsState.update { it.copy(statusMessage = err.message ?: "Could not open file") }
            }
        }
    }

    fun clearDocumentsStatus() {
        _documentsState.update { it.copy(statusMessage = null, lastDeletedIds = emptyList()) }
    }

    // ---------------- Auto-Backup & Sync ----------------
    fun loadDeviceAlbums() {
        viewModelScope.launch(Dispatchers.IO) {
            val albums = MediaStoreScanner.scanDeviceAlbums(
                context = app,
                includePhotos = _includePhotos.value,
                includeVideos = _includeVideos.value
            )
            _deviceAlbums.value = albums
        }
    }

    fun setAutoBackupEnabled(enabled: Boolean) {
        prefs.setAutoBackupEnabled(enabled)
        _autoBackupEnabled.value = enabled
        if (enabled) {
            SyncScheduler.scheduleFromPrefs(app, prefs)
        } else {
            SyncScheduler.cancelAllBackupWork(app)
            viewModelScope.launch { dao.resetInterruptedUploads() }
        }
        viewModelScope.launch { repo.registerCurrentDevice() }
    }

    fun setWifiOnly(enabled: Boolean) {
        prefs.setWifiOnly(enabled)
        _wifiOnly.value = enabled
        SyncScheduler.scheduleFromPrefs(app, prefs)
    }

    fun setChargingOnly(enabled: Boolean) {
        prefs.setChargingOnly(enabled)
        _chargingOnly.value = enabled
        SyncScheduler.scheduleFromPrefs(app, prefs)
    }

    fun setBatteryNotLow(enabled: Boolean) {
        prefs.setBatteryNotLow(enabled)
        _batteryNotLow.value = enabled
        SyncScheduler.scheduleFromPrefs(app, prefs)
    }

    fun setPauseOnRoaming(enabled: Boolean) {
        prefs.setPauseOnRoaming(enabled)
        _pauseOnRoaming.value = enabled
        SyncScheduler.scheduleFromPrefs(app, prefs)
    }

    fun setIncludePhotos(enabled: Boolean) {
        prefs.setIncludePhotos(enabled)
        _includePhotos.value = enabled
        loadDeviceAlbums()
    }

    fun setIncludeVideos(enabled: Boolean) {
        prefs.setIncludeVideos(enabled)
        _includeVideos.value = enabled
        loadDeviceAlbums()
    }

    fun setBackupNewOnly(newOnly: Boolean) {
        prefs.setBackupNewOnly(newOnly)
        _backupNewOnly.value = newOnly
        if (newOnly && prefs.getBackupSinceEpochSec() == 0L) {
            prefs.setBackupSinceEpochSec(System.currentTimeMillis() / 1000L)
        }
    }

    fun markNowAsBaseline() {
        prefs.setBackupSinceEpochSec(System.currentTimeMillis() / 1000L)
        viewModelScope.launch { dao.clearPendingQueue() }
    }

    fun setMaxFileSizeMb(mb: Int) {
        prefs.setMaxFileSizeMb(mb)
        _maxFileSizeMb.value = mb
    }

    fun setSyncFrequency(freq: String) {
        prefs.setSyncFrequency(freq)
        _syncFrequency.value = freq
        SyncScheduler.scheduleFromPrefs(app, prefs)
    }

    fun setSkipDuplicates(enabled: Boolean) {
        prefs.setSkipDuplicates(enabled)
        _skipDuplicates.value = enabled
    }

    fun toggleFolderSelection(bucketName: String) {
        val next = _selectedFolders.value.toMutableSet()
        if (bucketName in next) next.remove(bucketName) else next.add(bucketName)
        prefs.setSelectedFolders(next)
        _selectedFolders.value = next
    }

    fun setBackupFolderName(name: String) {
        prefs.setBackupFolderName(name)
        _backupFolderName.value = prefs.getBackupFolderName()
    }

    fun triggerBackupNow() {
        SyncScheduler.enqueueImmediateBackup(app)
    }

    fun stopBackupNow() {
        SyncScheduler.cancelAllBackupWork(app)
        viewModelScope.launch { dao.resetInterruptedUploads() }
    }

    fun clearPendingQueue() {
        SyncScheduler.cancelAllBackupWork(app)
        viewModelScope.launch {
            dao.clearPendingQueue()
            repo.registerCurrentDevice()
        }
    }

    fun retryFailedBackups() {
        viewModelScope.launch {
            dao.resetFailedToPending()
            SyncScheduler.enqueueImmediateBackup(app)
            refreshSyncCenter()
        }
    }

    // ---------------- P5 Unified Sync Center & Run Detail ----------------
    fun refreshSyncCenter() {
        viewModelScope.launch {
            _syncCenterState.update { it.copy(isLoading = it.summary == null, error = null) }
            val bucketMap = kotlinx.coroutines.withContext(Dispatchers.IO) {
                dao.getPendingCountsByBucket().associate { it.bucketName to it.cnt }
            }
            val sumRes = repo.getSyncSummary()
            if (sumRes.isSuccess) {
                val summary = sumRes.getOrThrow()
                val active = repo.getSyncActive().getOrNull()?.items.orEmpty()
                val att = repo.getSyncAttention(errorCode = _syncCenterState.value.selectedErrorGroup).getOrNull()
                val runsRes = repo.getSyncRuns(typeFilter = _syncCenterState.value.historyTypeFilter).getOrNull()
                val localRuns = if (runsRes == null || runsRes.runs.isEmpty()) {
                    repo.getLocalRuns(30, 0).map { it.toDto() }
                } else runsRes.runs
                _syncCenterState.update {
                    it.copy(
                        summary = summary,
                        serverActiveItems = active,
                        serverAttentionItems = att?.items ?: it.serverAttentionItems,
                        attentionGroups = att?.groups ?: summary.attentionByError,
                        attentionTotal = att?.total ?: summary.attentionCount,
                        historyRuns = localRuns,
                        historyNextCursor = runsRes?.nextCursor,
                        historyHasMore = runsRes?.hasMore ?: false,
                        pendingByBucket = bucketMap,
                        lastLocalBackupMs = prefs.getLastBackupAtMs(),
                        isLoading = false,
                        isOffline = false,
                        error = null
                    )
                }
            } else {
                val localRuns = repo.getLocalRuns(30, 0).map { it.toDto() }
                val cached = repo.getCachedSyncSummary()
                _syncCenterState.update {
                    it.copy(
                        summary = cached ?: it.summary,
                        historyRuns = if (localRuns.isNotEmpty()) localRuns else it.historyRuns,
                        pendingByBucket = bucketMap,
                        lastLocalBackupMs = prefs.getLastBackupAtMs(),
                        isLoading = false,
                        isOffline = true,
                        error = if (cached == null && localRuns.isEmpty()) sumRes.exceptionOrNull()?.message else null
                    )
                }
            }
        }
    }

    fun setSyncAttentionGroupFilter(group: String?) {
        _syncCenterState.update { it.copy(selectedErrorGroup = group) }
        viewModelScope.launch {
            repo.getSyncAttention(errorCode = group).onSuccess { att ->
                _syncCenterState.update {
                    it.copy(
                        serverAttentionItems = att.items,
                        attentionGroups = att.groups,
                        attentionTotal = att.total
                    )
                }
            }
        }
    }

    fun setSyncHistoryTypeFilter(type: String?) {
        _syncCenterState.update { it.copy(historyTypeFilter = type) }
        viewModelScope.launch {
            repo.getSyncRuns(typeFilter = type).onSuccess { res ->
                _syncCenterState.update {
                    it.copy(
                        historyRuns = res.runs,
                        historyNextCursor = res.nextCursor,
                        historyHasMore = res.hasMore
                    )
                }
            }
        }
    }

    fun loadMoreSyncRuns() {
        val st = _syncCenterState.value
        val cur = st.historyNextCursor ?: return
        if (!st.historyHasMore) return
        viewModelScope.launch {
            repo.getSyncRuns(typeFilter = st.historyTypeFilter, cursor = cur).onSuccess { res ->
                _syncCenterState.update {
                    it.copy(
                        historyRuns = it.historyRuns + res.runs,
                        historyNextCursor = res.nextCursor,
                        historyHasMore = res.hasMore
                    )
                }
            }
        }
    }

    fun retryServerOrLocalAttention(serverItemId: String? = null, localUri: String? = null) {
        viewModelScope.launch {
            if (!localUri.isNullOrBlank()) {
                dao.retrySingleByUri(localUri)
                SyncScheduler.enqueueImmediateBackup(app)
            }
            if (!serverItemId.isNullOrBlank()) {
                repo.retrySyncItems(itemIds = listOf(serverItemId))
            }
            refreshSyncCenter()
        }
    }

    fun retryAllAttention() {
        viewModelScope.launch {
            dao.resetFailedToPending()
            SyncScheduler.enqueueImmediateBackup(app)
            repo.retrySyncItems(allFailed = true)
            refreshSyncCenter()
        }
    }

    fun skipAttentionItem(serverItemId: String? = null, localUri: String? = null) {
        viewModelScope.launch {
            if (!localUri.isNullOrBlank()) {
                dao.markSkippedOrResolved(localUri)
            }
            if (!serverItemId.isNullOrBlank()) {
                repo.skipAttentionItems(itemIds = listOf(serverItemId))
            }
            refreshSyncCenter()
        }
    }

    fun pauseAllSync() {
        viewModelScope.launch {
            if (isBackupRunning.value) stopBackupNow()
            repo.pauseSync()
            refreshSyncCenter()
        }
    }

    fun resumeAllSync() {
        viewModelScope.launch {
            repo.resumeSync()
            refreshSyncCenter()
        }
    }

    fun startAllSyncNow(hasMediaPerm: Boolean) {
        if (hasMediaPerm) triggerBackupNow()
        viewModelScope.launch {
            repo.startSync()
            refreshSyncCenter()
        }
    }

    fun openRunDetail(runId: String) {
        _runDetailState.value = SyncRunDetailUiState(runId = runId, isLoading = true)
        viewModelScope.launch {
            val detailRes = repo.getSyncRunDetail(runId)
            if (detailRes.isSuccess) {
                _runDetailState.update { it.copy(detail = detailRes.getOrThrow(), isOfflineFallback = false) }
            } else {
                val localRun = repo.getLocalRunById(runId)
                _runDetailState.update {
                    it.copy(
                        detail = localRun?.toDetailDto(),
                        isOfflineFallback = localRun != null,
                        error = if (localRun == null) detailRes.exceptionOrNull()?.message else null
                    )
                }
            }
            loadRunDetailItems(reset = true)
        }
    }

    fun updateRunDetailFilters(
        query: String = _runDetailState.value.query,
        kind: String = _runDetailState.value.kindFilter,
        status: String = _runDetailState.value.statusFilter,
        sort: String = _runDetailState.value.sort,
        order: String = _runDetailState.value.order
    ) {
        _runDetailState.update {
            it.copy(query = query, kindFilter = kind, statusFilter = status, sort = sort, order = order)
        }
        loadRunDetailItems(reset = true)
    }

    fun loadRunDetailItems(reset: Boolean = true) {
        val st = _runDetailState.value
        if (st.runId.isBlank()) return
        loadRunItemsJob?.cancel()
        loadRunItemsJob = viewModelScope.launch {
            val cursor = if (reset) null else st.nextCursor
            _runDetailState.update { it.copy(isLoading = reset, error = null) }
            val res = repo.getSyncRunItems(
                runId = st.runId,
                status = st.statusFilter.takeIf { it != "all" },
                kind = st.kindFilter.takeIf { it != "all" },
                query = st.query.takeIf { it.isNotBlank() },
                sort = st.sort,
                order = st.order,
                cursor = cursor,
                limit = 50
            )
            if (res.isSuccess) {
                val body = res.getOrThrow()
                _runDetailState.update { cur ->
                    cur.copy(
                        items = if (reset) body.items else cur.items + body.items,
                        nextCursor = body.nextCursor,
                        hasMore = body.hasMore,
                        isLoading = false,
                        isOfflineFallback = false
                    )
                }
            } else {
                val offset = if (reset) 0 else st.items.size
                val localItems = repo.getLocalRunItems(
                    runId = st.runId,
                    status = st.statusFilter.takeIf { it != "all" },
                    kind = st.kindFilter.takeIf { it != "all" },
                    query = st.query.takeIf { it.isNotBlank() },
                    limit = 50,
                    offset = offset
                ).map { it.toDto() }
                _runDetailState.update { cur ->
                    cur.copy(
                        items = if (reset) localItems else cur.items + localItems,
                        hasMore = localItems.size >= 50,
                        isLoading = false,
                        isOfflineFallback = true,
                        error = if (localItems.isEmpty() && reset) res.exceptionOrNull()?.message else null
                    )
                }
            }
        }
    }

    private fun SyncRunEntity.toDto() = SyncRunDto(
        id = id,
        source = source,
        sourceId = sourceId,
        type = type,
        startedAt = java.time.Instant.ofEpochMilli(startedAtMs).toString(),
        finishedAt = finishedAtMs?.let { java.time.Instant.ofEpochMilli(it).toString() },
        status = status,
        syncedCount = syncedCount,
        photoCount = photoCount,
        videoCount = videoCount,
        documentCount = documentCount,
        audioCount = audioCount,
        otherCount = otherCount,
        bytesTotal = bytesTotal,
        failedCount = failedCount,
        skippedCount = skippedCount,
        durationSeconds = finishedAtMs?.let { ((it - startedAtMs) / 1000L).toInt().coerceAtLeast(0) },
        errorSummary = errorSummary
    )

    private fun SyncRunEntity.toDetailDto() = SyncRunDetailDto(
        id = id,
        source = source,
        type = type,
        startedAt = java.time.Instant.ofEpochMilli(startedAtMs).toString(),
        finishedAt = finishedAtMs?.let { java.time.Instant.ofEpochMilli(it).toString() },
        status = status,
        syncedCount = syncedCount,
        photoCount = photoCount,
        videoCount = videoCount,
        documentCount = documentCount,
        audioCount = audioCount,
        otherCount = otherCount,
        bytesTotal = bytesTotal,
        failedCount = failedCount,
        skippedCount = skippedCount,
        durationSeconds = finishedAtMs?.let { ((it - startedAtMs) / 1000L).toInt().coerceAtLeast(0) }
    )

    private fun SyncItemEntity.toDto() = SyncItemDto(
        id = id,
        runId = runId,
        fileId = fileId,
        fileRef = fileRef,
        name = name,
        kind = kind,
        size = size,
        status = status,
        errorCode = errorCode,
        errorMessage = errorMessage,
        processedAt = java.time.Instant.ofEpochMilli(processedAtMs).toString()
    )

    // ---------------- Settings ----------------
    fun loadSettingsData() {
        viewModelScope.launch {
            _settingsState.update { it.copy(isLoading = true, error = null) }
            val meRes = repo.refreshUser()
            val stats = repo.getStorageStats().getOrNull()
            val sessions = repo.getSessions().getOrDefault(emptyList())
            val devices = repo.getDevices().getOrDefault(emptyList())
            _settingsState.update {
                it.copy(
                    user = prefs.getUser(),
                    storageStats = stats,
                    sessions = sessions,
                    devices = devices,
                    isLoading = false,
                    error = meRes.exceptionOrNull()?.message
                )
            }
        }
    }

    fun revokeSession(sessionId: String) {
        viewModelScope.launch {
            repo.revokeSession(sessionId).onSuccess { loadSettingsData() }
        }
    }

    fun revokeOtherSessions() {
        viewModelScope.launch {
            repo.revokeOtherSessions().onSuccess { loadSettingsData() }
        }
    }

    fun disconnectDevice(deviceId: String) {
        viewModelScope.launch {
            repo.disconnectDevice(deviceId).onSuccess { loadSettingsData() }
        }
    }

    fun signOut() {
        SyncScheduler.cancelAllBackupWork(app)
        viewModelScope.launch {
            repo.logout()
        }
    }

    companion object {
        private const val KEY_LOGIN_STEP = "login_step"
        private const val KEY_LOGIN_PHONE = "login_phone"
        private const val KEY_LOGIN_BASE_URL = "login_base_url"
        private const val KEY_LOGIN_FROM_2FA = "login_from_2fa"
        private const val KEY_DRIVE_SEARCH = "drive_search"
        private const val KEY_DRIVE_FAV_ONLY = "drive_fav_only"
        private const val KEY_DRIVE_CATEGORY = "drive_category"
        private const val KEY_PHOTOS_FILTER = "photos_filter"
        private const val KEY_DOCS_SUBTYPE = "docs_subtype"
        private const val KEY_DOCS_SORT = "docs_sort"
        private const val KEY_DOCS_ORDER = "docs_order"
        private const val KEY_DOCS_GROUP = "docs_group"
        private const val KEY_DOCS_VIEW = "docs_view"
    }
}
